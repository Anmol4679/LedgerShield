import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { availableParallelism, cpus, platform, release, totalmem } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { StatusCode } from "@hyperledger/fabric-gateway";
import { createPool, CHANNEL } from "../../backend/dist/database.js";
import { indexStatus } from "../../backend/dist/api.js";
import { transactionValidation } from "../../backend/dist/fabric.js";
import { apiClient } from "../phase3-client.mjs";
import { connectBank } from "../fabric/gateway.mjs";
import { distribution, summarize } from "./stats.mjs";

const parsed = parseArgs({ options: {
  output: { type: "string", default: ".phase6/ledger" },
  samples: { type: "string", default: "16" },
  "contention-waves": { type: "string", default: "3" },
  "ml-waves": { type: "string", default: "1" },
} }).values;
const levels = [1, 2, 4, 8];
const n = Number(parsed.samples), conflictWaves = Number(parsed["contention-waves"]), mlWaves = Number(parsed["ml-waves"]);
if (!Number.isInteger(n) || n < 8 || n > 32 || n % 8 ||
    !Number.isInteger(conflictWaves) || conflictWaves < 1 || conflictWaves > 4 ||
    !Number.isInteger(mlWaves) || mlWaves < 1 || mlWaves > 2) {
  throw new Error("Use 8, 16, 24 or 32 samples, 1–4 contention waves and 1–2 ML waves.");
}
const amount = "10000";
const openingBalance = "1000000";
const marker = createHash("sha256").update("LedgerShield Phase 6 synthetic workload marker; no off-chain report").digest("hex");
const run = randomUUID().slice(0, 12).replaceAll("-", "");
const root = parsed.output;
await mkdir(root); // A run never overwrites another run.
const pool = createPool("api");
const readApi = apiClient();
const all = [];
const resources = [];
const indexPollMs = 50;
const now = () => performance.now();
const elapsed = (start) => now() - start;
const stageData = { synthetic: [], contention: [], ml: [] };
const meta = {
  schemaVersion: 1, run, startedAt: new Date().toISOString(),
  config: { levels, samplesPerLevel: n, contentionWaves: conflictWaves, mlWaves, amountPaise: amount, openingBalancePaise: openingBalance,
    indexPollMs, load: "closed-loop per lane; synthetic stages serial; synchronized contention endorsement barrier" },
};
const digestBytes = (bytes) => createHash("sha256").update(bytes).digest("hex");
const name = (...parts) => ["syn","bench",run,...parts].join("-");
const signature = (payment, creation) => [payment, creation, "100", "benchmark-synthetic-v1", marker, marker];
const shortError = (error) => ({ name: error?.name ?? "Error", code: Number.isInteger(error?.code) ? error.code : null });
const assertValid = (attempt) => assert.equal(attempt.outcome, "VALID", "A setup or settlement transaction did not validate.");

async function banks(org, role) {
  const bank = await connectBank(org, role);
  resources.push(bank);
  return bank;
}
function cli(cmd, args) {
  try { return execFileSync(cmd, args, { encoding: "utf8", timeout: 5000, stdio: ["ignore", "pipe", "ignore"] }).trim(); }
  catch { return null; }
}
async function pin() {
  const artifact = ".phase4a/run-v2/graph";
  const manifest = JSON.parse(await readFile(join(artifact, "manifest.json"), "utf8"));
  const response = await fetch("http://127.0.0.1:8000/v1/models", { signal: AbortSignal.timeout(5000) });
  assert.ok(response.ok, "FastAPI metadata unavailable.");
  const loaded = await response.json();
  const bytes = digestBytes(await readFile(join(artifact, "model.joblib")));
  assert.equal(loaded.available, true);
  assert.equal(loaded.modelVersion, manifest.modelVersion);
  assert.equal(loaded.modelDigest, bytes);
  assert.equal(manifest.modelDigest, bytes);
  return { modelVersion: loaded.modelVersion, modelDigest: bytes, featureSchemaVersion: loaded.featureSchemaVersion,
    dependencies: manifest.dependencies };
}

async function measureAttempt(bank, method, args, category, details = {}, prepared) {
  const start = prepared?.start ?? now();
  const proposal = prepared?.proposal ?? bank.contract.newProposal(method, { arguments: args });
  const sample = { category, method, ...details, id: proposal.getTransactionId(), outcome: "UNKNOWN" };
  all.push(sample);
  let stage = "endorse";
  try {
    const tx = prepared?.tx ?? await proposal.endorse();
    sample.endorseMs = prepared?.endorseMs ?? elapsed(start);
    stage = "submit";
    const submitStart = now();
    const commit = await tx.submit();
    sample.submitAckMs = elapsed(submitStart);
    stage = "validation";
    const status = await commit.getStatus();
    sample.code = status.code;
    sample.block = String(status.blockNumber);
    sample.outcome = status.code === StatusCode.VALID ? "VALID" : "INVALID";
  } catch (error) {
    sample.error = { stage, ...shortError(error) };
    if (stage === "endorse") sample.outcome = "REJECTED";
  } finally {
    sample.latencyMs = elapsed(start);
    sample.ack = now();
  }
  if (sample.outcome === "VALID" && category === "load") pendingProjection.set(sample.id, sample);
  return sample;
}

const pendingProjection = new Map();
let observerStop = false;
let observationFailures = 0;
async function observeProjection() {
  while (!observerStop) {
    if (pendingProjection.size) {
      try {
        const { rows } = await pool.query("SELECT transaction_id FROM ledger_transactions WHERE channel=$1 AND transaction_id=ANY($2)",
          [CHANNEL, [...pendingProjection.keys()]]);
        for (const { transaction_id: id } of rows) {
          const sample = pendingProjection.get(id);
          sample.indexDelayMs = elapsed(sample.ack);
          pendingProjection.delete(id);
        }
      } catch {
        observationFailures += 1;
      }
    }
    await sleep(indexPollMs);
  }
}
async function waitFor(check, predicate, timeoutMs) {
  const start = now();
  do {
    const value = await check();
    if (predicate(value)) return value;
    await sleep(250);
  } while (elapsed(start) < timeoutMs);
  throw new Error("The measured workflow did not reach its expected observation within the deadline.");
}
async function lanes(concurrency, items, task) {
  let cursor = 0;
  const results = [];
  await Promise.all(Array.from({ length: concurrency }, async (_, lane) => {
    while (cursor < items.length) {
      const index = cursor++;
      results[index] = await task(items[index], lane);
    }
  }));
  return results;
}

async function initializePairs(admins, pairs) {
  await lanes(8, pairs.flatMap(({ a, b }) => [[admins[0], a], [admins[1], b]]), async ([bank, id]) => {
    const account = await measureAttempt(bank, "CreateAccount", [id, openingBalance], "setup", { account: id });
    assertValid(account);
  });
}
async function loadLevel(c, admins, clients) {
  const pairs = Array.from({ length: c }, (_, lane) => ({ a: name("load", c, lane, "a"), b: name("load", c, lane, "b") }));
  await initializePairs(admins, pairs);
  const items = Array.from({ length: n }, (_, index) => ({ id: name("load", c, index, "pay"), lane: index % c }));
  const result = { concurrency: c, stages: {} };
  const started = now();
  for (const stage of ["reservation", "attestation", "settlement"]) {
    const stageStart = now();
    const records = stage === "reservation" ? items :
      items.filter((item) => item.reservation.outcome === "VALID" && (stage !== "settlement" || item.attestation.outcome === "VALID"));
    const stageLane = async (item, lane) => {
      const { op, first, second } = clients[lane];
      const { a, b } = pairs[lane];
      const metadata = { concurrency: c, stage, payment: item.id, lane };
      let tx;
      if (stage === "reservation") {
        item.sender = a;
        item.receiver = b;
        tx = await measureAttempt(op, "InitiatePayment", [item.id, a, b, amount], "load", metadata);
      } else {
        tx = await measureAttempt(stage === "attestation" ? first : second, "SubmitRiskAssessment",
          signature(item.id, item.reservation.id), "load", metadata);
      }
      item[stage] = tx;
      return tx;
    };
    const samples = (await Promise.all(clients.slice(0,c).map(async (_, lane) => {
      const results = [];
      for (const item of records.filter((row) => row.lane === lane)) results.push(await stageLane(item, lane));
      return results;
    }))).flat();
    result.stages[stage] = { elapsedMs: elapsed(stageStart), samples };
  }
  result.elapsedMs = elapsed(started);
  const scheduled = items.filter((item) => item.settlement?.outcome === "VALID");
  await lanes(c, scheduled, async (item, lane) => {
    const state = await clients[lane].second.evaluate("GetPayment", item.id);
    assert.equal(state.status, "SETTLED");
    assert.equal(state.settlement.transactionId, item.settlement.id);
  });
  await lanes(c, pairs, async ({ a, b }, lane) => {
    const client = clients[lane];
    const [sender, receiver] = await Promise.all([client.op.evaluate("GetAccount", a), client.second.evaluate("GetAccount", b)]);
    const completed = BigInt(scheduled.filter((item) => item.sender === a).length) * BigInt(amount);
    assert.equal(sender.balancePaise, String(BigInt(openingBalance) - completed));
    assert.equal(receiver.balancePaise, String(BigInt(openingBalance) + completed));
    const pending = BigInt(items.filter((item) => item.sender === a && item.reservation.outcome === "VALID" &&
      item.settlement?.outcome !== "VALID").length) * BigInt(amount);
    assert.equal(sender.reservedPaise, String(pending));
  });
  result.lifecycle = distribution(scheduled.map((item) => item.settlement.ack - item.reservation.ack + item.reservation.latencyMs));
  stageData.synthetic.push(result);
  console.log(`Fabric load level ${c} finished with ${scheduled.length} valid settlements.`);
}

async function contentionLevel(c, admins, clients) {
  const a = name("race", c, "a"), b = name("race", c, "b");
  await initializePairs(admins, [{ a, b }]);
  const trials = [];
  for (let wave = 0; wave < conflictWaves; wave++) {
    const attempts = await Promise.all(Array.from({ length: c }, async (_, lane) => {
      const start = now(), id = name("race", c, wave, lane, "pay");
      const bank = clients[lane].op;
      const proposal = bank.contract.newProposal("InitiatePayment", { arguments: [id, a, b, amount] });
      return { start, id, bank, proposal, tx: await proposal.endorse(), endorseMs: elapsed(start) };
    }));
    const release = now();
    const results = await Promise.all(attempts.map(({ id, bank, ...prepared }, lane) =>
      measureAttempt(bank, "InitiatePayment", [], "contention", { concurrency: c, wave, lane, payment: id }, prepared)));
    const winners = results.filter((item) => item.outcome === "VALID");
    trials.push({ wave, elapsedMs: now() - Math.min(...attempts.map((item) => item.start)),
      submitWindowMs: elapsed(release), results });
    const balance = await clients[0].op.evaluate("GetAccount", a);
    assert.equal(balance.reservedPaise, String(BigInt(amount) * BigInt(winners.length)));
    for (const winner of winners) {
      const first = await measureAttempt(clients[0].first, "SubmitRiskAssessment", signature(winner.payment,winner.id),"cleanup");
      assertValid(first);
      const second = await measureAttempt(clients[0].second, "SubmitRiskAssessment", signature(winner.payment,winner.id),"cleanup");
      assertValid(second);
    }
    await waitFor(async () => {
      const { rows } = await pool.query("SELECT next_block::text FROM indexer_checkpoints WHERE channel=$1", [CHANNEL]);
      return rows[0]?.next_block;
    }, (block) => block && results.every((item) => item.block && BigInt(block) > BigInt(item.block)), 15000);
    const invalid = results.filter((item) => item.outcome === "INVALID");
    const check = await pool.query("SELECT count(*)::int AS count FROM ledger_transactions WHERE channel=$1 AND transaction_id=ANY($2)",
      [CHANNEL, invalid.map((item) => item.id)]);
    assert.equal(check.rows[0].count, 0, "An invalid commit was indexed.");
    assert.equal(winners.length, 1);
    assert.equal(invalid.filter((item) => item.code === StatusCode.MVCC_READ_CONFLICT).length, c - 1);
  }
  const [sender, receiver] = await Promise.all([clients[0].op.evaluate("GetAccount", a),clients[0].second.evaluate("GetAccount", b)]);
  assert.equal(sender.reservedPaise, "0");
  assert.equal(sender.balancePaise, String(BigInt(openingBalance) - BigInt(amount) * BigInt(conflictWaves)));
  assert.equal(receiver.balancePaise, String(BigInt(openingBalance) + BigInt(amount) * BigInt(conflictWaves)));
  stageData.contention.push({ concurrency: c, trials });
  console.log(`Contention level ${c} completed ${conflictWaves} controlled waves.`);
}

async function mlLevel(c, admins, reviewer) {
  const pairs = Array.from({ length: c * mlWaves }, (_, i) =>
    ({ a: name("ml", c, i, "a"), b: name("ml", c, i, "b"), payment: "syn-ml-" + name(c, i, "pay") }));
  await initializePairs(admins, pairs);
  const samples = [];
  const start = now();
  await lanes(c, pairs, async ({ a, b, payment }) => {
    const began = now();
    const sample = { concurrency: c, payment };
    samples.push(sample);
    try {
      const reservation = await readApi(1, "payment-operator", "/payments",
        { paymentId: payment, senderAccountId: a, receiverAccountId: b, amountPaise: amount, assessmentMode: "ml" });
      sample.reservationHttpMs = elapsed(began);
      sample.reservation = reservation.body.transactionId ?? null;
      sample.reservationOutcome = reservation.body.outcome ?? "NO_VALIDATION";
      assert.equal(reservation.status, 201);
      assert.equal(sample.reservationOutcome, "VALID");
      const states = await waitFor(async () => {
        const { rows } = await pool.query(`SELECT j.state,p.status AS decision,j.msp FROM ledgershield_offchain.ml_jobs j
          JOIN payments p USING(channel,payment_id) WHERE j.channel=$1 AND j.payment_id=$2 ORDER BY j.msp`, [CHANNEL, payment]);
        return rows;
      }, (rows) => rows.some((row) => ["CONFLICT", "FAILED"].includes(row.state)) ||
        (rows.length === 2 && rows.every((row) => row.state === "VERIFIED" && row.decision !== "AWAITING_ASSESSMENTS")), 120000);
      assert.ok(states.every((row) => row.state === "VERIFIED"), "ML job did not verify.");
      sample.verifiedLifecycleMs = elapsed(began);
      sample.decision = states[0].decision;
      const verificationStart = now();
      const evidence = await readApi(1, "reviewer", `/payments/${payment}/risk-reports`);
      sample.verificationHttpMs = elapsed(verificationStart);
      assert.equal(evidence.status, 200);
      assert.equal(evidence.body.items.length, 2);
      assert.ok(evidence.body.items.every((item) => item.verification === "VERIFIED"));
      sample.banks = evidence.body.items.map((item) => {
        assert.ok([item.featureMs,item.predictionMs,item.inferenceMs,item.contextMs].every(Number.isFinite));
        assert.equal(item.report.modelDigest, meta.model.modelDigest);
        return { msp:item.msp, score:item.report.score, transactionId:item.assessmentTransactionId,
          featureMs:item.featureMs, predictionMs:item.predictionMs, inferenceHttpMs:item.inferenceMs, contextMs:item.contextMs };
      });
      const ledger = await reviewer.evaluate("GetPayment", payment);
      assert.equal(ledger.status, sample.decision);
    } catch (error) {
      sample.error = shortError(error);
    }
  });
  stageData.ml.push({ concurrency: c, elapsedMs: elapsed(start), samples });
  console.log(`ML level ${c} verified ${samples.filter((item) => item.banks).length} of ${pairs.length} payments.`);
}

const observer = observeProjection();
try {
  meta.model = await pin();
  meta.environment = {
    platform: platform(), kernel: release(), logicalCpus: availableParallelism(), cpu: cpus()[0]?.model,
    memoryBytes: totalmem(), node: process.version, npm: cli("npm", ["--version"]),
    baseCommit: cli("git", ["rev-parse", "HEAD"]),
    harnessSha256: digestBytes(await readFile(new URL(import.meta.url))),
    fabricGatewayVersion: JSON.parse(await readFile("node_modules/@hyperledger/fabric-gateway/package.json","utf8")).version,
    docker: cli("docker", ["version", "--format", "{{.Server.Version}}"]),
    containers: cli("docker", ["inspect", "--format", "{{.Name}} {{.Config.Image}} {{.HostConfig.Memory}} {{.HostConfig.NanoCpus}}",
      "peer0.org1.example.com","peer0.org2.example.com","orderer.example.com","ledgershield-postgres-1"])?.split("\n") ?? [],
    topology: "one local WSL2 host, two peers, one orderer, dual-peer endorsement; no WAN",
  };
  const initial = await indexStatus(pool);
  assert.equal(initial.caughtUp, true, "Start from a caught-up projection.");
  meta.initialBlock = initial.lastProcessedBlock;
  const admins = await Promise.all([banks(1,"account-admin"),banks(2,"account-admin")]);
  const reader = await banks(1,"reviewer");
  const clients = await Promise.all(Array.from({ length: 8 }, async () => {
    const [op,first,second] = await Promise.all([banks(1,"payment-operator"),banks(1,"risk-assessor"),banks(2,"risk-assessor")]);
    return {op,first,second};
  }));
  const a = name("warm","a"), b = name("warm","b");
  await initializePairs(admins, [{ a, b }]);
  await Promise.all(clients.flatMap((client) => Object.values(client).map((bank) => bank.evaluate("GetAccount", a))));
  const warm = name("warm","pay");
  const reservation = await measureAttempt(clients[0].op, "InitiatePayment", [warm,a,b,amount], "warmup");
  assertValid(reservation);
  for (const bank of [clients[0].first,clients[0].second]) {
    assertValid(await measureAttempt(bank,"SubmitRiskAssessment",signature(warm,reservation.id),"warmup"));
  }
  for (const c of levels) await loadLevel(c, admins, clients);
  for (const c of levels) await contentionLevel(c, admins, clients);
  for (const c of levels) await mlLevel(c, admins, reader);
  for (const attempt of all.filter((item) => item.outcome === "UNKNOWN")) {
    try { attempt.reconciledCode = await transactionValidation(reader, attempt.id); } catch { attempt.reconciledCode = null; }
  }
  const final = await waitFor(() => indexStatus(pool), (status) => status.caughtUp === true, 15000);
  meta.finalBlock = final.lastProcessedBlock;
  if (all.some((item) => item.outcome === "UNKNOWN") || stageData.synthetic.some((cell) =>
    Object.values(cell.stages).some((stage) => stage.samples.length !== n || stage.samples.some((tx) => tx.outcome !== "VALID"))) ||
    stageData.ml.some((cell) => cell.samples.some((sample) => sample.error))) process.exitCode = 2;
} catch (error) {
  meta.error = { ...shortError(error), message: error instanceof assert.AssertionError ? error.message.split("\n")[0] : "Benchmark interrupted; inspect completed stages." };
  console.error(meta.error.message);
  process.exitCode = 1;
} finally {
  observerStop = true;
  await observer;
  resources.forEach((resource) => resource.close());
  await pool.end();
  const synthetic = stageData.synthetic.map((cell) => ({
    concurrency: cell.concurrency, lifecycle: cell.lifecycle,
    combined: summarize(Object.values(cell.stages).flatMap((stage) => stage.samples), cell.elapsedMs),
    stages: Object.fromEntries(Object.entries(cell.stages).map(([label, stage]) => [label, summarize(stage.samples, stage.elapsedMs)])),
  }));
  const contention = stageData.contention.map((cell) => ({
    concurrency: cell.concurrency, waves: cell.trials.length,
    ...summarize(cell.trials.flatMap((trial) => trial.results), cell.trials.reduce((sum, trial) => sum + trial.elapsedMs, 0)),
  }));
  const ml = stageData.ml.map((cell) => {
    const banks = cell.samples.flatMap((sample) => sample.banks ?? []);
    const outcomes = {};
    for (const sample of cell.samples) {
      const outcome = sample.banks ? sample.decision : "UNVERIFIED";
      outcomes[outcome] = (outcomes[outcome] ?? 0) + 1;
    }
    return {
      concurrency: cell.concurrency, attemptedPayments: cell.samples.length, verifiedPayments: banks.length / 2,
      elapsedMs: cell.elapsedMs, outcomes, reservationHttp: distribution(cell.samples.map((sample) => sample.reservationHttpMs)),
      lifecycle: distribution(cell.samples.map((sample) => sample.verifiedLifecycleMs)),
      verificationHttp: distribution(cell.samples.map((sample) => sample.verificationHttpMs)),
      ...Object.fromEntries(["featureMs","predictionMs","inferenceHttpMs","contextMs"].map((key) =>
        [key, distribution(banks.map((bank) => bank[key]))])),
    };
  });
  meta.completedAt = new Date().toISOString();
  meta.complete = !process.exitCode && synthetic.length === 4 && contention.length === 4 && ml.length === 4;
  meta.indexObservationFailures = observationFailures;
  meta.unobservedValidCommits = pendingProjection.size;
  await writeFile(join(root,"samples.json"), JSON.stringify({ ...meta, stages: stageData, attempts: all }, null, 2) + "\n", {flag:"wx"});
  await writeFile(join(root,"ledger.json"), JSON.stringify({ ...meta, synthetic, contention, ml }, null, 2) + "\n", {flag:"wx"});
}
