import assert from "node:assert/strict";
import { once } from "node:events";
import { execFile, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { promisify } from "node:util";
import { test } from "node:test";
import { common } from "@hyperledger/fabric-protos";
import { StatusCode } from "@hyperledger/fabric-gateway";
import { apiClient, until } from "../../scripts/phase3-client.mjs";
import { createApp } from "../../backend/dist/app.js";
import { createApi } from "../../backend/dist/api.js";
import { decodeBlock } from "../../backend/dist/block-decoder.js";
import { checkpoint, projectBlock } from "../../backend/dist/projection.js";
import { CHANNEL, createPool } from "../../backend/dist/database.js";
import { connectReader, connectBank, ledgerHeight } from "../../backend/dist/fabric.js";
import { runIndexer } from "../../backend/dist/indexer.js";
import { reconcile } from "../../backend/dist/reconcile.js";
import { settledEdges } from "../../backend/dist/graph.js";
import { reportDigest, verifyReport } from "../../backend/dist/reports.js";

const exec = promisify(execFile);
const tag = randomUUID().replaceAll("-", "").slice(0, 12);
const originalSchema = `ledgershield_projection_test_${tag}`;
const recoverySchema = `ledgershield_projection_replay_${tag}`;
const active = new Set();

async function migrate(schema) {
  await exec(process.execPath, ["backend/dist/migrate.js"], {
    env: { ...process.env, LS_PROJECTION_SCHEMA: schema }, timeout: 30_000,
  });
}

async function blocksFromZero() {
  const connection = await connectReader();
  let stream;
  try {
    const height = await ledgerHeight(connection);
    stream = await connection.network.getBlockEvents({ startBlock: 0n });
    const blocks = [];
    const invalid = [];
    for await (const block of stream) {
      const decoded = decodeBlock(block);
      blocks.push(decoded);
      const flags = block.getMetadata().getMetadataList_asU8()[common.BlockMetadataIndex.TRANSACTIONS_FILTER];
      for (const [position, bytes] of block.getData().getDataList_asU8().entries()) {
        if (flags[position] === StatusCode.VALID) continue;
        const envelope = common.Envelope.deserializeBinary(bytes);
        const payload = common.Payload.deserializeBinary(envelope.getPayload_asU8());
        invalid.push(common.ChannelHeader.deserializeBinary(payload.getHeader().getChannelHeader_asU8()).getTxId());
      }
      if (decoded.number + 1n === height) return { blocks, invalid };
    }
    assert.fail("Fabric block stream ended before the snapshot tip");
  } finally {
    stream?.close();
    connection.close();
  }
}

function childIndexer(schema) {
  const child = spawn(process.execPath, ["backend/dist/indexer-main.js"], {
    env: { ...process.env, LS_PROJECTION_SCHEMA: schema }, stdio: ["ignore", "ignore", "pipe"],
  });
  child.stderr.on("data", (output) => {
    if (String(output).includes("Indexer connection or transaction interrupted")) {
      child.observedReconnect = true;
    }
  });
  active.add(child);
  child.once("exit", () => active.delete(child));
  return child;
}

test("Phase 3 with real Fabric, PostgreSQL and authenticated HTTP", { timeout: 330_000 }, async (t) => {
  t.after(async () => {
    for (const child of active) child.kill("SIGTERM");
  });
  await migrate(originalSchema);
  const sql = createPool("api", originalSchema);
  const writer = createPool("indexer", originalSchema);
  const admin = createPool("bootstrap", originalSchema);
  const abort = new AbortController();
  let indexing;
  let unknown = false;
  let submissions = 0;
  let compete;
  const apiApp = createApp(() => sql.query("SELECT 1"), createApi({ pool: sql, readCommitCode: async (tx) => {
    if (compete) {
      const gate = compete;
      gate.arrivals++;
      if (gate.arrivals === 2) {
        compete = undefined;
        gate.resolve();
      }
      await gate.promise;
    }
    const status = await (await tx.submit()).getStatus();
    submissions++;
    if (unknown) {
      unknown = false;
      throw new Error("Simulated lost commit response after the real submission");
    }
    return status.code;
  }}));
  const listener = apiApp.listen(0, "127.0.0.1");
  await once(listener, "listening");
  const api = apiClient(`http://127.0.0.1:${listener.address().port}`);
  t.after(async () => {
    abort.abort();
    await indexing;
    await new Promise((resolve) => listener.close(resolve));
    await Promise.all([sql.end(), writer.end(), admin.end()]);
  });
  const { blocks, invalid } = await blocksFromZero();
  const firstWrite = blocks.find((block) => block.transactions.length);
  assert.ok(firstWrite);
  const send = async (org, role, endpoint, payload, options) => {
    const result = await api(org, role, endpoint, payload, options);
    assert.equal(result.status, 201, JSON.stringify(result.body));
    assert.equal(result.body.outcome, "VALID");
    return result.body;
  };
  const waitFor = (path, match, org = 1, role = "reviewer") => until(() => api(org, role, path),
    (response) => response.status === 200 && match(response.body));
  const syntheticDigest = createHash("sha256").update("synthetic integration test").digest("hex");
  const balances = (a, b) => Promise.all([api(1, "account-admin", `/accounts/${a}`), api(2, "account-admin", `/accounts/${b}`)]);
  let lowPayment;
  let verifiedReport;

  await t.test("backfills from zero, excludes invalid transactions and reads both contract schemas", async () => {
    assert.equal((await checkpoint(sql)).next_block, "0");
    await runIndexer(writer, abort.signal, true);
    assert.equal((await checkpoint(sql)).next_block, (blocks.at(-1).number + 1n).toString());
    assert.ok(invalid.length > 0);
    assert.equal((await sql.query("SELECT 1 FROM ledger_transactions WHERE transaction_id=ANY($1)", [invalid])).rowCount, 0);
    const { rows: [counts] } = await sql.query(`SELECT
      (SELECT count(*) FROM payments WHERE schema_version=1) AS legacy,
      (SELECT count(*) FROM payments WHERE schema_version=2) AS current,
      (SELECT count(*) FROM risk_assessments) AS assessments,
      (SELECT count(*) FROM review_decisions) AS reviews`);
    assert.ok(Object.values(counts).every((count) => BigInt(count) > 0n));
    assert.ok((await reconcile(sql)).matches);
    t.diagnostic(JSON.stringify({ originalSchema, ...counts, invalidExcluded: invalid.length }));
  });

  await t.test("duplicate deliveries from two writers leave event and state counts unchanged", async () => {
    const before = await sql.query("SELECT count(*) FROM ledger_events");
    assert.deepEqual(await Promise.all([projectBlock(writer, firstWrite), projectBlock(writer, firstWrite)]),
      ["duplicate", "duplicate"]);
    assert.deepEqual(await sql.query("SELECT count(*) FROM ledger_events").then((result) => result.rows), before.rows);
    await assert.rejects(() => projectBlock(writer, { ...firstWrite, hash: "0".repeat(64) }), /Replay block/);
  });

  await t.test("rejects invalid credentials, roles, impersonation fields and malformed inputs", async () => {
    assert.equal((await api(1, "reviewer", "/payments", undefined, { token: "0".repeat(64) })).status, 401);
    assert.equal((await api(1, "reviewer", "/accounts", { accountId: "syn-spoof-1", openingBalancePaise: "25" },
      { headers: { "x-role": "account-admin", "x-org": "Org2MSP" } })).status, 403);
    assert.equal((await api(1, "account-admin", "/accounts", {
      accountId: "syn-spoof-1", openingBalancePaise: "25", ownerMSP: "Org2MSP",
    })).status, 400);
    assert.equal((await api(1, "account-admin", "/accounts", { accountId: "bad", openingBalancePaise: "x" })).status, 400);
    assert.equal((await api(1, "reviewer", "/payments?limit=101")).status, 400);
    assert.equal((await api(1, "account-admin", "/accounts", { accountId: "syn-large-1", openingBalancePaise: "a".repeat(19_000) })).status, 413);
    await assert.rejects(() => sql.query("UPDATE accounts SET last_tx=last_tx WHERE false"), { code: "42501" });
    assert.equal((await sql.query("SELECT current_user")).rows[0].current_user, "ledgershield_api");
  });

  await t.test("valid commits can wait for indexing and unknown HTTP outcomes reconcile without resubmission", async () => {
    const accountId = `syn-unknown-${tag}`;
    const payload = { accountId, openingBalancePaise: "80000" };
    const key = randomUUID();
    unknown = true;
    const before = submissions;
    const first = await api(1, "account-admin", "/accounts", payload, { key });
    assert.equal(first.status, 202);
    assert.equal(first.body.outcome, "UNKNOWN");
    const recovered = await send(1, "account-admin", "/accounts", payload, { key });
    assert.equal(recovered.transactionId, first.body.transactionId);
    assert.equal(recovered.projection, "AWAITING_INDEXING");
    assert.equal(submissions, before + 1);
    assert.equal((await api(1, "account-admin", `/accounts/${accountId}`)).status, 404);
    assert.equal((await api(1, "account-admin", "/accounts", { ...payload, openingBalancePaise: "80001" }, { key })).status, 409);
    const duplicate = await api(1, "account-admin", "/accounts", payload);
    assert.equal(duplicate.status, 422, JSON.stringify(duplicate.body));
    assert.equal(duplicate.body.code, "DUPLICATE_ACCOUNT");
    indexing = runIndexer(writer, abort.signal);
    await waitFor(`/accounts/${accountId}`, (account) => account.balancePaise === "80000");
    assert.equal((await api(2, "account-admin", `/accounts/${accountId}`)).status, 404);
  });

  await t.test("authorized API writes settle, hold, dual-approve and reject with auditable projections", async () => {
    for (const suffix of ["low", "approved", "rejected"]) {
      const prefix = `syn-bootstrap-http-${tag}-${suffix}`;
      const senderAccountId = `${prefix}-a`, receiverAccountId = `${prefix}-b`, paymentId = `${prefix}-pay`;
      const path = `/payments/${paymentId}`;
      await send(1, "account-admin", "/accounts", { accountId: senderAccountId, openingBalancePaise: "100000" });
      await send(2, "account-admin", "/accounts", { accountId: receiverAccountId, openingBalancePaise: "25000" });
      await send(1, "payment-operator", "/payments", { paymentId, senderAccountId, receiverAccountId, amountPaise: "30000", assessmentMode: "bootstrap" });
      const reserved = await waitFor(path, (value) => value.status === "AWAITING_ASSESSMENTS");
      const initialHistory = await api(1, "reviewer", `${path}/history`);
      const cutoff = initialHistory.body.items[0];
      const { creationTransactionId } = reserved.body;
      for (const bank of [1, 2]) {
        const score = bank === 1 && suffix !== "low" ? 6000 : 1500;
        const payload = { paymentCreationTransactionId: creationTransactionId, score, modelVersion: "synthetic-http-v1",
          modelDigest: syntheticDigest, reportHash: syntheticDigest };
        if (bank === 1 && suffix === "low") {
          const { paymentId, creationTransactionId, createdAt, senderAccountId, receiverAccountId, senderMSP, receiverMSP, amountPaise, currency } = reserved.body;
          verifiedReport = { format: "ledgershield-report-v1", payment: { paymentId, creationTransactionId, createdAt,
            senderAccountId, receiverAccountId, senderMSP, receiverMSP, amountPaise, currency }, assessorMSP: "Org1MSP",
            score, modelVersion: payload.modelVersion, modelDigest: payload.modelDigest, featureSchemaVersion: "synthetic-v1",
            cutoff: { blockNumber: cutoff.blockNumber, transactionPosition: cutoff.transactionPosition },
            explanation: { method: "synthetic", features: [{ name: "velocity", contributionMicros: 250 }] } };
          payload.reportHash = reportDigest(verifiedReport);
          assert.equal((await api(1, "payment-operator", `${path}/assessments`, payload)).status, 403);
        }
        await send(bank, "risk-assessor", `${path}/assessments`, payload);
      }
      if (suffix !== "low") {
        await waitFor(path, (value) => value.status === "HOLD");
        assert.equal((await api(1, "risk-assessor", `${path}/reviews`, {
          decision: "APPROVE", reasonCode: "FALSE_POSITIVE",
        })).status, 403);
        const alerts = await api(1, "reviewer", "/alerts?status=HOLD&limit=100");
        const alert = alerts.body.items.find((item) => item.paymentId === paymentId);
        assert.deepEqual(alert.riskScores, { Org1MSP: 6000, Org2MSP: 1500 });
        if (suffix === "approved") {
          await send(1, "reviewer", `${path}/reviews`, { decision: "APPROVE", reasonCode: "VERIFIED_PAYMENT" });
          const result = await api(1, "reviewer", path);
          assert.equal(result.body.status, "HOLD");
          assert.equal((await balances(senderAccountId, receiverAccountId))[0].body.reservedPaise, "30000");
        }
        await send(2, "reviewer", `${path}/reviews`, suffix === "approved"
          ? { decision: "APPROVE", reasonCode: "VERIFIED_PAYMENT" }
          : { decision: "REJECT", reasonCode: "SUSPECTED_FRAUD" });
      }
      const final = suffix === "rejected" ? "REJECTED" : "SETTLED";
      await waitFor(path, (value) => value.status === final);
      const projection = await balances(senderAccountId, receiverAccountId);
      assert.deepEqual(projection.map((result) => result.body.balancePaise),
        final === "SETTLED" ? ["70000", "55000"] : ["100000", "25000"]);
      assert.ok(projection.every((result) => result.body.reservedPaise === "0"));
      const audit = await api(2, "reviewer", `${path}/history`);
      assert.equal(audit.body.items.at(-1).event, final === "SETTLED" ? "PaymentSettled" : "PaymentRejected");
      const risks = await api(1, "reviewer", `${path}/assessments`);
      const reviews = await api(1, "reviewer", `${path}/reviews`);
      assert.equal(risks.body.items.length, 2);
      assert.equal(reviews.body.items.length, suffix === "low" ? 0 : suffix === "approved" ? 2 : 1);
      if (suffix === "low") {
        assert.ok(verifyReport(verifiedReport, risks.body.items[0]));
        assert.ok(!verifyReport({ ...verifiedReport, score: 1501 }, risks.body.items[0]));
        lowPayment = { paymentId, senderAccountId, finalEvent: audit.body.items.at(-1) };
      } else {
        const alerts = await api(1, "reviewer", `/alerts?status=${final}&limit=100`);
        const found = alerts.body.items.filter((item) => item.paymentId === paymentId);
        assert.equal(found.length, 1);
        assert.equal(found[0].resolutionTransactionId, audit.body.items.at(-1).transactionId);
      }
    }
    const list = await api(1, "reviewer", `/payments?limit=1&q=syn-bootstrap-http-${tag}&status=SETTLED&direction=outgoing`);
    assert.equal(list.body.items.length, 1);
    assert.equal(list.body.page.nextOffset, 1);
    const status = await api(1, "reviewer", "/ledger/status");
    assert.equal(status.body.fabricGateway, "up");
    assert.equal(status.body.lagBlocks, "0");
    assert.ok((await api(1, "reviewer", "/dashboard/summary")).body.byStatus.length);
  });

  await t.test("temporal edges exclude payments at the cutoff and account filters retain one settled edge", async () => {
    assert.ok(lowPayment);
    const before = { blockNumber: lowPayment.finalEvent.blockNumber, transactionPosition: lowPayment.finalEvent.transactionPosition };
    const outgoing = { from: "2020-01-01T00:00:00Z", to: "2099-01-01T00:00:00Z", senderAccountId: lowPayment.senderAccountId };
    assert.deepEqual(await settledEdges(sql, { ...outgoing, before }), []);
    const edges = await settledEdges(sql, { ...outgoing, before: { ...before, transactionPosition: before.transactionPosition + 1 } });
    assert.equal(edges.length, 1);
    assert.equal(edges[0].paymentId, lowPayment.paymentId);
    assert.equal(edges[0].amountPaise, "30000");
  });

  await t.test("HTTP returns MVCC conflict after validating two competing Fabric submissions", async () => {
    const senderAccountId = `syn-api-race-${tag}-a`;
    const receiverAccountId = `syn-api-race-${tag}-b`;
    await send(1, "account-admin", "/accounts", { accountId: senderAccountId, openingBalancePaise: "10000" });
    await send(2, "account-admin", "/accounts", { accountId: receiverAccountId, openingBalancePaise: "5000" });
    const gate = { ...Promise.withResolvers(), arrivals: 0 };
    const timeout = setTimeout(() => gate.reject(new Error("Two proposals did not reach the endorsement barrier")), 10_000);
    compete = gate;
    try {
      const outcomes = await Promise.all(["one", "two"].map((suffix) => api(1, "payment-operator", "/payments", {
        paymentId: `syn-api-race-${tag}-${suffix}`, senderAccountId, receiverAccountId, amountPaise: "8000",
      })));
      assert.deepEqual(outcomes.map(({ status }) => status).sort(), [201, 409]);
      assert.equal(outcomes.find(({ status }) => status === 409).body.code, "MVCC_READ_CONFLICT");
      await waitFor(`/accounts/${senderAccountId}`, (row) => row.reservedPaise === "8000");
    } finally {
      compete = undefined;
      clearTimeout(timeout);
    }
  });

  await t.test("isolated SQL tampering is detected without changing Fabric and a shadow replay preserves the report", async (scenario) => {
    assert.ok(lowPayment && verifiedReport);
    const file = `.fabric/phase3-test-report-${tag}.json`;
    await writeFile(file, JSON.stringify(verifiedReport), { flag: "wx", mode: 0o600 });
    await exec(process.execPath, ["backend/dist/report-main.js", file], {
      env: { ...process.env, LS_PROJECTION_SCHEMA: originalSchema }, timeout: 25_000,
    });
    const reportCount = async () => (await sql.query(
      "SELECT count(*) FROM ledgershield_offchain.assessment_reports WHERE payment_id=$1", [lowPayment.paymentId])).rows[0].count;
    assert.equal(await reportCount(), "1");
    assert.ok((await reconcile(sql)).matches);
    const bank = await connectBank(1, "reviewer");
    scenario.after(() => bank.close());
    const before = await bank.evaluate("GetAccount", lowPayment.senderAccountId);
    assert.equal((await admin.query(`UPDATE accounts SET record=jsonb_set(record,'{balancePaise}','"71000"')
      WHERE channel=$1 AND account_id=$2`, [CHANNEL, lowPayment.senderAccountId])).rowCount, 1);
    const dirty = await reconcile(sql);
    assert.equal(dirty.matches, false);
    assert.deepEqual(dirty.results.find((result) => result.table === "accounts").issues,
      [{ table: "accounts", key: lowPayment.senderAccountId, problem: "different" }]);
    assert.deepEqual(await bank.evaluate("GetAccount", lowPayment.senderAccountId), before);
    scenario.diagnostic(`Detected controlled modification in ${originalSchema} for ${lowPayment.senderAccountId}.`);
  });

  await t.test("an interrupted block rolls back, and the worker reconnects after a database disconnect", async (scenario) => {
    await migrate(recoverySchema);
    const recovery = createPool("api", recoverySchema);
    const injector = createPool("bootstrap", recoverySchema);
    scenario.after(() => Promise.all([recovery.end(), injector.end()]));
    await injector.query(`CREATE TABLE test_fault (enabled boolean NOT NULL);
      INSERT INTO test_fault VALUES (true);
      GRANT SELECT ON test_fault TO ledgershield_indexer;
      CREATE FUNCTION hold_test_write() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF (SELECT enabled FROM test_fault) THEN PERFORM pg_sleep(15); END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER hold_test_write AFTER INSERT ON ledger_events FOR EACH ROW EXECUTE FUNCTION hold_test_write()`);
    const sleeper = () => until(async () => (await injector.query(
      "SELECT pid FROM pg_stat_activity WHERE application_name=$1 AND wait_event='PgSleep'",
      [`indexer:${recoverySchema}`])).rows[0]?.pid, Boolean);
    const interrupted = childIndexer(recoverySchema);
    const pid = await sleeper();
    assert.equal((await checkpoint(recovery)).next_block, firstWrite.number.toString());
    assert.equal((await recovery.query("SELECT count(*) FROM ledger_events")).rows[0].count, "0");
    const exited = once(interrupted, "exit");
    interrupted.kill("SIGKILL");
    await exited;
    await injector.query("SELECT pg_terminate_backend($1)", [pid]);
    assert.equal((await checkpoint(recovery)).next_block, firstWrite.number.toString());

    const resumed = childIndexer(recoverySchema);
    const resumedPid = await sleeper();
    assert.equal((await checkpoint(recovery)).next_block, firstWrite.number.toString());
    await injector.query("UPDATE test_fault SET enabled=false");
    assert.ok((await injector.query("SELECT pg_terminate_backend($1) AS terminated", [resumedPid])).rows[0].terminated);
    const reader = await connectReader();
    const height = await ledgerHeight(reader).finally(() => reader.close());
    await until(() => checkpoint(recovery), (value) => BigInt(value.next_block) === height, 40);
    assert.equal(resumed.observedReconnect, true);
    assert.ok((await reconcile(recovery)).matches);
    const { rows: [restored] } = await recovery.query("SELECT balance_paise FROM accounts WHERE account_id=$1", [lowPayment.senderAccountId]);
    assert.equal(restored.balance_paise, "70000");
    assert.equal((await recovery.query("SELECT count(*) FROM ledgershield_offchain.assessment_reports WHERE payment_id=$1",
      [lowPayment.paymentId])).rows[0].count, "1");
    scenario.diagnostic(`Shadow ${recoverySchema} rebuilt through block ${height - 1n} after a killed process and terminated SQL connection.`);
    const stopped = once(resumed, "exit");
    resumed.kill("SIGTERM");
    await stopped;
  });
});
