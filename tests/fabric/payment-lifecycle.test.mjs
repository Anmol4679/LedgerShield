import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { EndorseError, StatusCode } from "@hyperledger/fabric-gateway";
import { CHAINCODE, connectMember, decode, fabricSamplesDir } from "../../scripts/fabric/gateway.mjs";
import { createPayment, openPaymentClients, riskArguments } from "../../scripts/fabric/payment-fixtures.mjs";

const assess = (bank, payment, score) => bank.submit("SubmitRiskAssessment", ...riskArguments(payment, bank, score));
const approve = (bank, payment) => bank.submit("SubmitReviewDecision", payment.paymentId, "APPROVE", "VERIFIED_PAYMENT");
const reject = (bank, payment) => bank.submit("SubmitReviewDecision", payment.paymentId, "REJECT", "SUSPECTED_FRAUD");

async function rejectedAtEndorsement(action, code) {
  await assert.rejects(action, (error) => {
    assert.ok(error instanceof EndorseError, String(error));
    const reasons = [error.message, ...error.details.map((entry) => entry.message)].join("\n");
    assert.match(reasons, new RegExp(code));
    return true;
  });
}

function checkAccount(account, balance, reserved) {
  assert.equal(account.balancePaise, balance);
  assert.equal(account.reservedPaise, reserved);
  assert.equal(account.availableBalancePaise, (BigInt(balance) - BigInt(reserved)).toString());
  assert.ok(BigInt(balance) >= BigInt(reserved) && BigInt(reserved) >= 0n);
}

async function committedEvent(reader, result, name, excludedStatus) {
  const events = await reader.network.getChaincodeEvents(CHAINCODE, {
    startBlock: excludedStatus?.blockNumber ?? result.status.blockNumber,
  });
  try {
    for await (const event of events) {
      assert.notEqual(event.transactionId, excludedStatus?.transactionId, "invalid transaction appeared in the committed event stream");
      if (event.transactionId !== result.status.transactionId) continue;
      assert.equal(event.eventName, name);
      const body = decode(event.payload);
      assert.equal(body.paymentId, result.record.paymentId);
      assert.equal(body.senderAccountId, result.record.senderAccountId);
      assert.equal(body.receiverAccountId, result.record.receiverAccountId);
      assert.equal(body.amountPaise, result.record.amountPaise);
      assert.equal(body.creationTransactionId, result.record.creationTransactionId);
      assert.equal(body.status, result.record.status);
      assert.equal(body.transactionId, result.status.transactionId);
      assert.match(body.timestamp, /\.\d{9}Z$/);
      return body;
    }
    assert.fail(`No committed ${name} event`);
  } finally {
    events.close();
  }
}

async function compete(t, participants, name, args) {
  const endorsed = await Promise.all(participants.map((participant, index) =>
    participant.contract.newProposal(name, { arguments: args[index] }).endorse()));
  const submitted = await Promise.all(endorsed.map((tx) => tx.submit()));
  const statuses = await Promise.all(submitted.map((tx) => tx.getStatus()));
  t.diagnostic(statuses.map(({ transactionId, code }) => `${transactionId}=${code}`).join(", "));
  assert.equal(statuses.filter((status) => status.successful && status.code === StatusCode.VALID).length, 1);
  assert.equal(statuses.filter((status) => !status.successful && status.code === StatusCode.MVCC_READ_CONFLICT).length, 1);
  return statuses;
}

test("Risk, settlement and dual-bank review on the real Fabric channel", { timeout: 240_000 }, async (t) => {
  const clients = await openPaymentClients();
  t.after(() => clients.close());
  const { a, b, operator } = clients;
  const open = async (scope, funding) => (await createPayment(clients, scope, funding)).reservation.record;
  const read = (bank, payment) => bank.evaluate("GetPayment", payment.paymentId);
  const risk = (bank, payment) => bank.evaluate("GetRiskAssessments", payment.paymentId);
  const reviews = (bank, payment) => bank.evaluate("GetReviewDecisions", payment.paymentId);
  const balances = async (payment, sender, reserved, receiver) => {
    const [source, destination] = await Promise.all([
      a.admin.evaluate("GetAccount", payment.senderAccountId),
      a.admin.evaluate("GetAccount", payment.receiverAccountId),
    ]);
    checkAccount(source, sender, reserved);
    checkAccount(destination, receiver, "0");
    return BigInt(source.balancePaise) + BigInt(destination.balancePaise);
  };
  const hold = async (payment, aScore, bScore) => {
    await assess(a.assessor, payment, aScore);
    const result = await assess(b.assessor, payment, bScore);
    assert.equal(result.record.status, "HOLD");
    await a.admin.observeCommit(result.status);
    return result;
  };

  await t.test("both low-risk scores settle atomically without changing an unrelated reservation", async () => {
    const payment = await open("low");
    const initialTotal = await balances(payment, "100000", "30000", "25000");
    const unrelated = (await operator.submit("InitiatePayment", `${payment.paymentId}-other`,
      payment.senderAccountId, payment.receiverAccountId, "5000")).record;
    const first = await assess(a.assessor, payment, 0);
    assert.equal(first.record.status, "AWAITING_ASSESSMENTS");
    const event = await committedEvent(a.admin, first, "RiskAssessmentRecorded");
    assert.equal(event.assessment.score, 0);
    assert.equal(event.assessment.assessorMSP, "Org1MSP");
    assert.equal(event.assessment.paymentCreationTransactionId, payment.creationTransactionId);
    assert.equal(event.assessment.assessmentPolicyVersion, "mvp-risk-v1");
    assert.deepEqual([event.assessment.modelDigest, event.assessment.reportHash], riskArguments(payment, a.assessor, 0).slice(4));
    await balances(payment, "100000", "35000", "25000");

    const second = await assess(b.assessor, payment, 5999);
    assert.equal(second.record.status, "SETTLED");
    assert.equal(second.record.settlement.method, "RISK_POLICY");
    const settled = await committedEvent(a.admin, second, "PaymentSettled");
    assert.equal(settled.assessment.assessorMSP, "Org2MSP");
    assert.equal(settled.assessment.paymentDigest, event.assessment.paymentDigest);
    assert.equal(settled.settlement.transactionId, second.status.transactionId);
    assert.equal(await balances(payment, "70000", "5000", "55000"), initialTotal);
    assert.equal((await read(a.admin, unrelated)).status, "AWAITING_ASSESSMENTS");
    assert.deepEqual(await read(b.admin, payment), await read(a.admin, payment));
    assert.deepEqual(await risk(a.admin, payment), await risk(b.admin, payment));
    await rejectedAtEndorsement(() => assess(a.assessor, payment, 10), "INVALID_PAYMENT_STATE");
    await rejectedAtEndorsement(() => approve(b.reviewer, payment), "INVALID_PAYMENT_STATE");
  });

  await t.test("exactly 6000 holds the payment, one review keeps funds reserved, and two distinct approvals settle", async () => {
    const payment = await open("threshold");
    await rejectedAtEndorsement(() => approve(a.reviewer, payment), "INVALID_PAYMENT_STATE");
    const result = await hold(payment, 1010, 6000);
    const held = await committedEvent(a.admin, result, "PaymentHeld");
    assert.equal(held.assessment.score, 6000);
    await rejectedAtEndorsement(() => assess(b.assessor, payment, 7000), "INVALID_PAYMENT_STATE");
    await rejectedAtEndorsement(() => approve(a.assessor, payment), "FORBIDDEN");
    await rejectedAtEndorsement(() => a.reviewer.submit("SubmitReviewDecision", payment.paymentId, "YES", "VERIFIED_PAYMENT"), "INVALID_DECISION");
    await rejectedAtEndorsement(() => a.reviewer.submit("SubmitReviewDecision", payment.paymentId, "APPROVE", "free-text"), "INVALID_REASON");
    const first = await approve(a.reviewer, payment);
    assert.equal(first.record.status, "HOLD");
    const event = await committedEvent(b.reviewer, first, "ReviewRecorded");
    assert.equal(event.review.reviewerMSP, "Org1MSP");
    assert.equal(event.review.decision, "APPROVE");
    assert.equal(event.review.reasonCode, "VERIFIED_PAYMENT");
    assert.match(event.review.actorId, /^[0-9a-f]{64}$/);
    await balances(payment, "100000", "30000", "25000");
    await rejectedAtEndorsement(() => reject(a.reviewer, payment), "DUPLICATE_REVIEW");

    const second = await approve(b.reviewer, payment);
    assert.equal(second.record.status, "SETTLED");
    assert.equal(second.record.settlement.method, "DUAL_BANK_REVIEW");
    const settled = await committedEvent(a.admin, second, "PaymentSettled");
    assert.equal(settled.review.reviewerMSP, "Org2MSP");
    assert.notEqual(settled.review.actorId, event.review.actorId);
    assert.deepEqual((await reviews(a.admin, payment)).map((record) => record.decision), ["APPROVE", "APPROVE"]);
    await balances(payment, "70000", "0", "55000");
    await rejectedAtEndorsement(() => approve(b.reviewer, payment), "INVALID_PAYMENT_STATE");
  });

  await t.test("two high assessments hold and a rejection releases just that reservation", async () => {
    const payment = await open("highs");
    const unrelated = (await operator.submit("InitiatePayment", `${payment.paymentId}-other`,
      payment.senderAccountId, payment.receiverAccountId, "6000")).record;
    const first = await assess(a.assessor, payment, 10000);
    assert.equal(first.record.status, "AWAITING_ASSESSMENTS");
    const second = await assess(b.assessor, payment, 7000);
    assert.equal(second.record.status, "HOLD");
    const result = await reject(b.reviewer, payment);
    assert.equal(result.record.status, "REJECTED");
    const event = await committedEvent(a.admin, result, "PaymentRejected");
    assert.equal(event.rejection.reviewerMSP, "Org2MSP");
    assert.equal(event.rejection.transactionId, event.review.transactionId);
    await balances(payment, "100000", "6000", "25000");
    assert.equal((await read(a.admin, unrelated)).status, "AWAITING_ASSESSMENTS");
    await rejectedAtEndorsement(() => reject(b.reviewer, payment), "INVALID_PAYMENT_STATE");
    await balances(payment, "100000", "6000", "25000");
  });

  await t.test("one bank's rejection after the other bank approves still releases funds", async () => {
    const payment = await open("approve-reject");
    await hold(payment, 9000, 1);
    const first = await approve(b.reviewer, payment);
    assert.equal(first.record.status, "HOLD");
    const last = await reject(a.reviewer, payment);
    assert.equal(last.record.status, "REJECTED");
    assert.deepEqual((await reviews(a.admin, payment)).map((record) => record.decision), ["REJECT", "APPROVE"]);
    await balances(payment, "100000", "0", "25000");
  });

  await t.test("invalid risk inputs, incorrect roles and a valid Fabric member without an app role are rejected", async (scenario) => {
    const payment = await open("invalid");
    const assessor = a.assessor;
    const unassigned = await connectMember(1, join(fabricSamplesDir, "test-network/organizations/peerOrganizations/org1.example.com/users/User1@org1.example.com/msp"));
    scenario.after(() => unassigned.close());
    for (const value of ["-1", "10001", "6.5", "01", "10000\n"]) {
      await rejectedAtEndorsement(() => assess(assessor, payment, value), "INVALID_SCORE");
    }
    const [id, originalTx, score, version, model, report] = riskArguments(payment, assessor, 500);
    await rejectedAtEndorsement(() => assessor.submit("SubmitRiskAssessment", id, originalTx, score, version, model, "bad"), "INVALID_HASH");
    await rejectedAtEndorsement(() => assessor.submit("SubmitRiskAssessment", id, originalTx, score, version, "bad", report), "INVALID_HASH");
    await rejectedAtEndorsement(() => assessor.submit("SubmitRiskAssessment", id, originalTx, score, "", model, report), "INVALID_MODEL_VERSION");
    await rejectedAtEndorsement(() => assessor.submit("SubmitRiskAssessment", id, "0".repeat(64), score, version, model, report), "PAYMENT_BINDING_MISMATCH");
    await rejectedAtEndorsement(() => assess(a.reviewer, payment, 100), "FORBIDDEN");
    await rejectedAtEndorsement(() => assess(unassigned, payment, 100), "FORBIDDEN");
    assert.deepEqual(await risk(a.admin, payment), []);
    await assess(assessor, payment, 555);
    await rejectedAtEndorsement(() => assess(assessor, payment, 9999), "DUPLICATE_ASSESSMENT");
    assert.deepEqual((await risk(a.admin, payment)).map((item) => item.score), [555]);
    await balances(payment, "100000", "30000", "25000");
  });

  await t.test("one endorsement fails validation and its event is excluded from the committed stream", async () => {
    const payment = await open("one-endorsement");
    const args = riskArguments(payment, a.assessor, 1999);
    const endorsed = await a.assessor.contract.newProposal("SubmitRiskAssessment", {
      arguments: args, endorsingOrganizations: ["Org1MSP"],
    }).endorse();
    const invalid = await (await endorsed.submit()).getStatus();
    assert.equal(invalid.successful, false);
    assert.equal(invalid.code, StatusCode.ENDORSEMENT_POLICY_FAILURE);
    assert.deepEqual(await risk(a.admin, payment), []);
    const valid = await assess(a.assessor, payment, 1999);
    await committedEvent(a.admin, valid, "RiskAssessmentRecorded", invalid);
    assert.equal((await risk(a.admin, payment)).length, 1);
  });

  await t.test("concurrent assessments conflict and re-reading permits safe settlement once", async (scenario) => {
    const payment = await open("assessment-race");
    const participants = [a.assessor, b.assessor];
    const scores = [1000, 2000];
    const statuses = await compete(scenario, participants, "SubmitRiskAssessment",
      participants.map((bank, index) => riskArguments(payment, bank, scores[index])));
    const loser = statuses.findIndex((status) => !status.successful);
    const retry = participants[loser];
    assert.equal((await read(retry, payment)).status, "AWAITING_ASSESSMENTS");
    assert.deepEqual((await risk(retry, payment)).map((entry) => entry.score), [scores[1 - loser]]);
    const valid = await assess(retry, payment, scores[loser]);
    assert.equal(valid.record.status, "SETTLED");
    await a.admin.observeCommit(valid.status);
    await balances(payment, "70000", "0", "55000");
  });

  await t.test("concurrent approvals conflict and a state-aware retry settles once", async (scenario) => {
    const payment = await open("approval-race");
    await hold(payment, 6000, 1);
    const participants = [a.reviewer, b.reviewer];
    const args = [payment.paymentId, "APPROVE", "VERIFIED_PAYMENT"];
    const statuses = await compete(scenario, participants, "SubmitReviewDecision", [args, args]);
    const retry = participants[statuses.findIndex((status) => !status.successful)];
    assert.equal((await read(retry, payment)).status, "HOLD");
    assert.equal((await reviews(retry, payment)).length, 1);
    const valid = await approve(retry, payment);
    assert.equal(valid.record.status, "SETTLED");
    await a.admin.observeCommit(valid.status);
    await rejectedAtEndorsement(() => approve(retry, payment), "INVALID_PAYMENT_STATE");
    await balances(payment, "70000", "0", "55000");
  });

  await t.test("concurrent rejections conflict and a second release is refused after re-reading", async (scenario) => {
    const payment = await open("rejection-race");
    await hold(payment, 6100, 2);
    const participants = [a.reviewer, b.reviewer];
    const args = [payment.paymentId, "REJECT", "SUSPECTED_FRAUD"];
    const statuses = await compete(scenario, participants, "SubmitReviewDecision", [args, args]);
    const retry = participants[statuses.findIndex((status) => !status.successful)];
    assert.equal((await read(retry, payment)).status, "REJECTED");
    assert.equal((await reviews(retry, payment)).length, 1);
    await rejectedAtEndorsement(() => reject(retry, payment), "INVALID_PAYMENT_STATE");
    await balances(payment, "100000", "0", "25000");
  });

  await t.test("the receiver balance cap aborts a settlement without storing a partial assessment or debit", async () => {
    const payment = await open("balance-cap", { receiverBalance: "1000000000000000" });
    await assess(a.assessor, payment, 250);
    await rejectedAtEndorsement(() => assess(b.assessor, payment, 500), "BALANCE_LIMIT");
    assert.equal((await read(a.admin, payment)).status, "AWAITING_ASSESSMENTS");
    assert.equal((await risk(a.admin, payment)).length, 1);
    await balances(payment, "100000", "30000", "1000000000000000");
  });

  await t.test("the old demo remains untouched and a controlled Phase 2A payment can complete", async (scenario) => {
    const baselinePath = process.env.LEDGERSHIELD_LEGACY_BASELINE ??
      new URL("../../.fabric/phase2b-baseline.json", import.meta.url);
    let baseline;
    try {
      baseline = JSON.parse(await readFile(baselinePath, "utf8"));
    } catch (error) {
      if (error.code !== "ENOENT" || process.env.LEDGERSHIELD_LEGACY_BASELINE) throw error;
      scenario.skip("No pre-upgrade snapshot on this checkout");
      return;
    }
    const { existing, sender, receiver, controlled } = baseline;
    assert.equal(existing.schemaVersion, 1);
    assert.equal(existing.status, "AWAITING_ASSESSMENTS");
    assert.deepEqual(await read(a.admin, existing), existing);
    assert.deepEqual(await read(b.admin, existing), existing);
    assert.deepEqual(await a.admin.evaluate("GetAccount", sender.accountId), sender);
    assert.deepEqual(await b.admin.evaluate("GetAccount", receiver.accountId), receiver);
    assert.deepEqual(await risk(a.admin, existing), []);
    assert.match(controlled.paymentId, /^syn-upgrade-[a-f0-9]{16}-pay$/);
    assert.notEqual(controlled.paymentId, existing.paymentId);
    assert.equal(controlled.schemaVersion, 1);

    const current = await read(a.admin, controlled);
    if (current.schemaVersion === 1) assert.deepEqual(current, controlled);
    if (current.status === "AWAITING_ASSESSMENTS") {
      const recorded = await risk(a.admin, controlled);
      if (!recorded.some((assessment) => assessment.assessorMSP === "Org1MSP")) {
        await assess(a.assessor, controlled, 100);
      }
      if (!recorded.some((assessment) => assessment.assessorMSP === "Org2MSP")) {
        const committed = await assess(b.assessor, controlled, 200);
        await a.admin.observeCommit(committed.status);
      }
    }
    const upgraded = await read(a.admin, controlled);
    assert.equal(upgraded.status, "SETTLED");
    assert.equal(upgraded.schemaVersion, 2);
    assert.equal(upgraded.creationTransactionId, controlled.creationTransactionId);
    assert.equal(upgraded.assessmentPolicyVersion, "mvp-risk-v1");
    assert.deepEqual((await risk(a.admin, controlled)).map((assessment) => assessment.score), [100, 200]);
    await balances(controlled, "7000", "0", "8000");
    assert.deepEqual(await read(a.admin, existing), existing);
  });
});
