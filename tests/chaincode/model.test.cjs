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
