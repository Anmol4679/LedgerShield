import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { apiClient, until } from "./phase3-client.mjs";

const api = apiClient();
const digest = (record) => createHash("sha256").update(JSON.stringify(record)).digest("hex");
const modelVersion = "synthetic-api-demo-v1";
const modelDigest = digest(["Synthetic demo evidence", modelVersion]);

async function write(org, role, endpoint, body) {
  const result = await api(org, role, endpoint, body);
  assert.equal(result.status, 201, `Expected valid commit for ${endpoint}, received ${result.status}`);
  assert.equal(result.body.outcome, "VALID");
  return result.body;
}

for (const scenario of [
  { name: "Automatic settlement", scores: [1200, 2300], reviews: [], terminal: "SETTLED" },
  { name: "Held then approved by both banks", scores: [1500, 6000], reviews: [[1,"APPROVE"],[2,"APPROVE"]], terminal: "SETTLED" },
  { name: "Held then rejected", scores: [8000, 7600], reviews: [[2,"REJECT"]], terminal: "REJECTED" },
]) {
  const prefix = `syn-bootstrap-api-${randomUUID().replaceAll("-", "").slice(0, 16)}`;
  const senderAccountId = `${prefix}-a`;
  const receiverAccountId = `${prefix}-b`;
  const paymentId = `${prefix}-pay`;
  const base = `/payments/${paymentId}`;
  await write(1, "account-admin", "/accounts", { accountId: senderAccountId, openingBalancePaise: "100000" });
  await write(2, "account-admin", "/accounts", { accountId: receiverAccountId, openingBalancePaise: "25000" });
  const reserved = await write(1, "payment-operator", "/payments", {
    paymentId, senderAccountId, receiverAccountId, amountPaise: "30000", assessmentMode: "bootstrap",
  });
  const steps = [{ state: "AWAITING_ASSESSMENTS", ...reserved }];
  const waitFor = (status) => until(() => api(1, "reviewer", base),
    (response) => response.status === 200 && response.body.status === status);
  await waitFor("AWAITING_ASSESSMENTS");
  for (const [i, score] of scenario.scores.entries()) {
    const org = i + 1;
    const assessed = await write(org, "risk-assessor", `${base}/assessments`, {
      paymentCreationTransactionId: reserved.transactionId, score, modelVersion, modelDigest,
      reportHash: digest(["Synthetic demo evidence", paymentId, org, score]),
    });
    const state = org === 1 ? "AWAITING_ASSESSMENTS" : scenario.reviews.length ? "HOLD" : scenario.terminal;
    await waitFor(state);
    steps.push({ state, score, ...assessed });
  }
  for (const [index, [org, decision]] of scenario.reviews.entries()) {
    const reviewed = await write(org, "reviewer", `${base}/reviews`, {
      decision, reasonCode: decision === "APPROVE" ? "VERIFIED_PAYMENT" : "SUSPECTED_FRAUD",
    });
    const state = index + 1 < scenario.reviews.length ? "HOLD" : scenario.terminal;
    await waitFor(state);
    steps.push({ state, decision, ...reviewed });
  }
  const history = (await api(1, "reviewer", `${base}/history`)).body.items;
  assert.equal(history.at(-1).event, scenario.terminal === "SETTLED" ? "PaymentSettled" : "PaymentRejected");
  const accounts = await Promise.all([
    api(1, "account-admin", `/accounts/${senderAccountId}`),
    api(2, "account-admin", `/accounts/${receiverAccountId}`),
  ]);
  const amounts = accounts.map(({ body }) => ({ id: body.accountId, balancePaise: body.balancePaise, reservedPaise: body.reservedPaise }));
  assert.deepEqual(amounts.map((row) => row.balancePaise), scenario.terminal === "SETTLED" ? ["70000", "55000"] : ["100000","25000"]);
  assert.ok(amounts.every(({ reservedPaise }) => reservedPaise === "0"));
  console.log(JSON.stringify({ scenario: scenario.name, paymentId, amountPaise: "30000", amountINR: "300.00", steps, accounts: amounts }));
}
