const assert = require("node:assert/strict");
const { test } = require("node:test");
const { LedgerShieldContract } = require("../../chaincode/dist/contract.js");
const { availableBalance, MAX_PAISE, parsePaise, validateId } = require("../../chaincode/dist/model.js");

test("synthetic IDs enforce format and length", () => {
  validateId("syn-a", "accountId");
  validateId("syn-" + "a".repeat(60), "accountId");
  for (const id of ["a", "syn-", "syn-upperA", "syn-a\n", "syn-a\0b", "syn-end-", "syn-" + "a".repeat(61)]) {
    assert.throws(() => validateId(id, "accountId"), /INVALID_IDENTIFIER/);
  }
});

test("canonical paise parsing supports exact bounds and rejects malformed inputs", () => {
  assert.equal(parsePaise("0", "balance"), 0n);
  assert.equal(parsePaise(MAX_PAISE.toString(), "balance"), MAX_PAISE);
  for (const value of ["", "-1", "01", "+1", "1.0", "1e3", " 1", "1\n", 123, (MAX_PAISE + 1n).toString()]) {
    assert.throws(() => parsePaise(value, "amount"), /INVALID_AMOUNT/);
  }
  assert.throws(() => parsePaise("0", "amount", false), /INVALID_AMOUNT/);
});

test("available balance is exact and rejects an invalid reservation", () => {
  assert.equal(availableBalance({ balancePaise: MAX_PAISE.toString(), reservedPaise: "1" }), MAX_PAISE - 1n);
  assert.equal(availableBalance({ balancePaise: "50", reservedPaise: "50" }), 0n);
  assert.throws(() => availableBalance({ balancePaise: "50", reservedPaise: "51" }), /INVALID_ACCOUNT_STATE/);
});

test("application access uses both recognized MSP and certificate role", async () => {
  const contract = new LedgerShieldContract();
  for (const [msp, role] of [["Org3MSP", "account-admin"], ["Org1MSP", null], ["Org1MSP", "reviewer"]]) {
    const ctx = { clientIdentity: { getMSPID: () => msp, getAttributeValue: () => role } };
    await assert.rejects(contract.CreateAccount(ctx, "syn-account", "0"), /FORBIDDEN/);
  }
});

test("typed listing closes the Fabric iterator after both success and decode failure", async () => {
  const contract = new LedgerShieldContract();
  for (const sample of ["{}", "invalid json"]) {
    let closed = false;
    const ctx = {
      clientIdentity: { getMSPID: () => "Org2MSP", getAttributeValue: () => "reviewer" },
      stub: {
        async getStateByPartialCompositeKey(type, attributes) {
          assert.equal(type, "payment");
          assert.deepEqual(attributes, []);
          return {
            async next() {
              return { value: { value: Buffer.from(sample) }, done: true };
            },
            async close() { closed = true; },
          };
        },
      },
    };
    if (sample === "{}") assert.deepEqual(await contract.ListPayments(ctx), [{}]);
    else await assert.rejects(contract.ListPayments(ctx), SyntaxError);
    assert.equal(closed, true);
  }
});

const {
  assessmentPolicy, parseScore, paymentDigest, releaseReservation, reviewDecision, reviewerActorId,
  settleBalances, validateEvidence,
} = require("../../chaincode/dist/payment-policy.js");

test("risk scores are bounded canonical integers with an inclusive upper bound", () => {
  for (const score of ["0", "5999", "6000", "10000"]) {
    assert.equal(parseScore(score), Number(score));
  }
  for (const score of ["-1", "10001", "6000.5", "6e3", "06000", "6000\n", " 1", 6000, ""]) {
    assert.throws(() => parseScore(score), /INVALID_SCORE/);
  }
});

test("evidence requires a bounded model version and two canonical SHA-256 digests", () => {
  const hash = "a".repeat(64);
  validateEvidence("synthetic-model-v1.0", hash, hash);
  for (const wrong of ["a".repeat(63), "A".repeat(64), "x".repeat(64), hash + "\n"]) {
    assert.throws(() => validateEvidence("v1", wrong, hash), /INVALID_HASH/);
    assert.throws(() => validateEvidence("v1", hash, wrong), /INVALID_HASH/);
  }
  for (const version of ["", "a".repeat(65), "_v1", "model version", "v1\n"]) {
    assert.throws(() => validateEvidence(version, hash, hash), /INVALID_MODEL_VERSION/);
  }
});

test("legacy policy mapping is explicit and unknown versions fail closed", () => {
  assert.equal(assessmentPolicy({ schemaVersion: 1 }), "mvp-risk-v1");
  assert.equal(assessmentPolicy({ schemaVersion: 2, assessmentPolicyVersion: "mvp-risk-v1" }), "mvp-risk-v1");
  assert.throws(() => assessmentPolicy({ schemaVersion: 2 }), /UNSUPPORTED_POLICY/);
  assert.throws(() => assessmentPolicy({ schemaVersion: 1, assessmentPolicyVersion: "future" }), /UNSUPPORTED_POLICY/);
});

test("the payment digest binds immutable terms while the reviewer actor stays pseudonymous", () => {
  const payment = {
    paymentId: "syn-pay", creationTransactionId: "original-tx", createdAt: "2026-01-01T00:00:00.000000000Z",
    senderAccountId: "syn-a", receiverAccountId: "syn-b", senderMSP: "Org1MSP", receiverMSP: "Org2MSP",
    amountPaise: "100", currency: "INR", status: "AWAITING_ASSESSMENTS",
  };
  const original = paymentDigest(payment);
  for (const [field, value] of Object.entries(payment)) {
    if (field === "status") continue;
    assert.notEqual(paymentDigest({ ...payment, [field]: value + "-different" }), original);
  }
  assert.equal(paymentDigest({ ...payment, status: "HOLD", schemaVersion: 2 }), original);
  const actor = reviewerActorId("Org1MSP", "synthetic-identity");
  assert.match(actor, /^[a-f0-9]{64}$/);
  assert.equal(reviewerActorId("Org1MSP", "synthetic-identity"), actor);
  assert.notEqual(reviewerActorId("Org2MSP", "synthetic-identity"), actor);
});

test("review decisions only accept reason codes for their decision", () => {
  assert.equal(reviewDecision("APPROVE", "VERIFIED_PAYMENT"), "APPROVE");
  assert.equal(reviewDecision("REJECT", "SUSPECTED_FRAUD"), "REJECT");
  assert.throws(() => reviewDecision("REJECT", "VERIFIED_PAYMENT"), /INVALID_REASON/);
  assert.throws(() => reviewDecision("APPROVE", "free text"), /INVALID_REASON/);
  assert.throws(() => reviewDecision("approved", "VERIFIED_PAYMENT"), /INVALID_DECISION/);
});

test("settlement conserves settled balance and preserves unrelated reservations", () => {
  const sender = { balancePaise: "100", reservedPaise: "75" };
  const receiver = { balancePaise: "50", reservedPaise: "20" };
  assert.deepEqual(settleBalances(sender, receiver, "30"), [
    { balancePaise: "70", reservedPaise: "45" },
    { balancePaise: "80", reservedPaise: "20" },
  ]);
  assert.deepEqual(releaseReservation(sender, 30n), { balancePaise: "100", reservedPaise: "45" });
  assert.deepEqual(sender, { balancePaise: "100", reservedPaise: "75" });
});

test("settlement fails closed on inadequate reservation, invalid state or receiver overflow", () => {
  const sender = { balancePaise: "100", reservedPaise: "75" };
  const receiver = { balancePaise: MAX_PAISE.toString(), reservedPaise: "0" };
  assert.throws(() => settleBalances(sender, receiver, "1"), /BALANCE_LIMIT/);
  assert.throws(() => settleBalances(sender, receiver, "76"), /INVALID_RESERVATION/);
  assert.throws(() => settleBalances({ balancePaise: "50", reservedPaise: "75" }, receiver, "1"), /INVALID_ACCOUNT_STATE/);
  assert.throws(() => releaseReservation(sender, 0n), /INVALID_RESERVATION/);
});
