import assert from "node:assert/strict";
import { test } from "node:test";
import { EndorseError, StatusCode } from "@hyperledger/fabric-gateway";
import { CHAINCODE, connectBank, decode, fixturePrefix } from "../../scripts/fabric/gateway.mjs";

function checkBalances(account, balance, reserved) {
  assert.equal(account.balancePaise, balance);
  assert.equal(account.reservedPaise, reserved);
  assert.equal(account.availableBalancePaise, (BigInt(balance) - BigInt(reserved)).toString());
  assert.ok(BigInt(balance) >= BigInt(reserved) && BigInt(reserved) >= 0n);
}

async function rejectsProposal(action, code) {
  await assert.rejects(action, (error) => {
    assert.ok(error instanceof EndorseError, String(error));
    const reasons = [error.message, ...error.details.map((detail) => detail.message)].join("\n");
    assert.match(reasons, new RegExp(code));
    return true;
  });
}

test("LedgerShield reservations on the real two-organization Fabric channel", { timeout: 180_000 }, async (t) => {
  const prefix = fixturePrefix("test");
  const sender = `${prefix}-a`;
  const receiver = `${prefix}-b`;
  const paymentId = `${prefix}-pay`;
  const raceSender = `${prefix}-race`;
  t.diagnostic(`Synthetic fixture prefix: ${prefix}`);

  async function open(org, role) {
    const bank = await connectBank(org, role);
    t.after(() => bank.close());
    return bank;
  }

  const adminA = await open(1, "account-admin");
  const adminB = await open(2, "account-admin");
  const operatorA = await open(1, "payment-operator");
  const reviewerB = await open(2, "reviewer");
  let payment;

  await t.test("Bank A creates an account owned by its certified MSP", async () => {
    const { record, status } = await adminA.submit("CreateAccount", sender, "100000");
    assert.equal(record.ownerMSP, "Org1MSP");
    assert.equal(record.bankId, "BANK_A");
    assert.equal(record.currency, "INR");
    assert.equal(record.creationTransactionId, status.transactionId);
    assert.match(record.createdAt, /\.\d{9}Z$/);
    checkBalances(record, "100000", "0");
  });

  await t.test("Bank B creates an account owned by its certified MSP", async () => {
    const { record } = await adminB.submit("CreateAccount", receiver, "25000");
    assert.equal(record.ownerMSP, "Org2MSP");
    assert.equal(record.bankId, "BANK_B");
    checkBalances(record, "25000", "0");
  });

  await t.test("both organizations can query the same account and list account keys", async () => {
    const fromA = await operatorA.evaluate("GetAccount", sender);
    assert.deepEqual(await reviewerB.evaluate("GetAccount", sender), fromA);
    const listed = await reviewerB.evaluate("ListAccounts");
    assert.ok(listed.some((account) => account.accountId === sender));
    assert.ok(listed.some((account) => account.accountId === receiver));
  });

  await t.test("duplicate and invalid account creation are rejected", async () => {
    await rejectsProposal(() => adminB.submit("CreateAccount", sender, "1"), "DUPLICATE_ACCOUNT");
    await rejectsProposal(() => adminA.submit("CreateAccount", `${prefix}-bad`, "-1"), "INVALID_AMOUNT");
  });

  await t.test("a payment operator cannot create an account", async () => {
    await rejectsProposal(() => operatorA.submit("CreateAccount", `${prefix}-bad`, "1"), "FORBIDDEN");
  });

  await t.test("a single peer endorsement cannot commit a valid write", async () => {
    const unauthorized = `${prefix}-one-peer`;
    const proposal = adminA.contract.newProposal("CreateAccount", {
      arguments: [unauthorized, "1"],
      endorsingOrganizations: ["Org1MSP"],
    });
    const endorsed = await proposal.endorse();
    const commit = await endorsed.submit();
    const status = await commit.getStatus();
    assert.equal(status.successful, false);
    assert.equal(status.code, StatusCode.ENDORSEMENT_POLICY_FAILURE);
    await assert.rejects(() => adminA.evaluate("GetAccount", unauthorized), /NOT_FOUND/);
  });

  await t.test("Bank A cannot reserve a Bank B balance", async () => {
    await rejectsProposal(
      () => operatorA.submit("InitiatePayment", `${prefix}-wrong`, receiver, sender, "1"),
      "FORBIDDEN",
    );
  });

  await t.test("a valid cross-bank payment commits a reservation and matching event", async () => {
    const { record, status } = await operatorA.submit("InitiatePayment", paymentId, sender, receiver, "30000");
    payment = record;
    assert.equal(payment.status, "AWAITING_ASSESSMENTS");
    assert.equal(payment.senderMSP, "Org1MSP");
    assert.equal(payment.receiverMSP, "Org2MSP");
    assert.equal(payment.amountPaise, "30000");
    assert.equal(payment.creationTransactionId, status.transactionId);
    const events = await operatorA.network.getChaincodeEvents(CHAINCODE, { startBlock: status.blockNumber });
    try {
      for await (const event of events) {
        if (event.transactionId !== status.transactionId) continue;
        assert.equal(event.eventName, "PaymentReserved");
        assert.deepEqual(decode(event.payload), payment);
        return;
      }
      assert.fail("Committed reservation event was not observed");
    } finally {
      events.close();
    }
  });

  await t.test("reservation reduces available funds while preserving sender balance", async () => {
    checkBalances(await adminA.evaluate("GetAccount", sender), "100000", "30000");
  });

  await t.test("receiver balance is unchanged before settlement", async () => {
    checkBalances(await adminB.evaluate("GetAccount", receiver), "25000", "0");
  });

  await t.test("insufficient available funds are rejected", async () => {
    await rejectsProposal(
      () => operatorA.submit("InitiatePayment", `${prefix}-excess`, sender, receiver, "70001"),
      "INSUFFICIENT_FUNDS",
    );
  });

  await t.test("invalid amounts, self-transfers and missing accounts are rejected", async () => {
    for (const amount of ["0", "-1", "1.25", "01", "1e2", "1000000000000001"]) {
      await rejectsProposal(
        () => operatorA.submit("InitiatePayment", `${prefix}-bad`, sender, receiver, amount),
        "INVALID_AMOUNT",
      );
    }
    await rejectsProposal(() => operatorA.submit("InitiatePayment", `${prefix}-bad`, sender, sender, "1"), "SELF_TRANSFER");
    await rejectsProposal(
      () => operatorA.submit("InitiatePayment", `${prefix}-bad`, sender, `${prefix}-missing`, "1"),
      "NOT_FOUND",
    );
  });

  await t.test("duplicate payment ID cannot reserve twice", async () => {
    await rejectsProposal(() => operatorA.submit("InitiatePayment", paymentId, sender, receiver, "30000"), "DUPLICATE_PAYMENT");
    checkBalances(await adminA.evaluate("GetAccount", sender), "100000", "30000");
  });

  await t.test("concurrent reservations produce one valid commit and one MVCC conflict", async (race) => {
    await adminA.submit("CreateAccount", raceSender, "10000");
    const ids = [`${prefix}-race-one`, `${prefix}-race-two`];
    const proposals = ids.map((id) => operatorA.contract.newProposal("InitiatePayment", {
      arguments: [id, raceSender, receiver, "8000"],
    }));
    const endorsed = await Promise.all(proposals.map((proposal) => proposal.endorse()));
    const submitted = await Promise.all(endorsed.map((tx) => tx.submit()));
    const statuses = await Promise.all(submitted.map((commit) => commit.getStatus()));
    race.diagnostic(statuses.map((status) => `${status.transactionId}: code ${status.code}`).join(", "));
    assert.equal(statuses.filter((status) => status.successful && status.code === StatusCode.VALID).length, 1);
    assert.equal(statuses.filter((status) => !status.successful && status.code === StatusCode.MVCC_READ_CONFLICT).length, 1);
    const winner = ids[statuses.findIndex((status) => status.successful)];
    const loser = ids[statuses.findIndex((status) => !status.successful)];
    assert.equal((await adminA.evaluate("GetPayment", winner)).amountPaise, "8000");
    await assert.rejects(() => adminA.evaluate("GetPayment", loser), /NOT_FOUND/);
    checkBalances(await adminA.evaluate("GetAccount", raceSender), "10000", "8000");
  });

  await t.test("account invariants survive all committed and rejected requests", async () => {
    checkBalances(await adminA.evaluate("GetAccount", sender), "100000", "30000");
    checkBalances(await adminB.evaluate("GetAccount", receiver), "25000", "0");
    checkBalances(await adminA.evaluate("GetAccount", raceSender), "10000", "8000");
  });

  await t.test("both peers return the same committed payment and list typed payment keys", async () => {
    assert.deepEqual(await adminA.evaluate("GetPayment", paymentId), payment);
    assert.deepEqual(await reviewerB.evaluate("GetPayment", paymentId), payment);
    const listed = await reviewerB.evaluate("ListPayments");
    assert.deepEqual(listed.find((record) => record.paymentId === paymentId), payment);
  });
});
