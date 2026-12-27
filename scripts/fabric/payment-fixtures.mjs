import { createHash } from "node:crypto";
import { connectBank, fixturePrefix } from "./gateway.mjs";

const modelVersion = "synthetic-payment-fixture-v1";
const sha256 = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const modelDigest = sha256({ name: modelVersion, kind: "synthetic fixture with manually assigned scores" });

export function riskArguments(payment, assessor, score) {
  const reportHash = sha256({
    kind: "synthetic test report", paymentId: payment.paymentId,
    paymentCreationTransactionId: payment.creationTransactionId, assessorMSP: assessor.mspID, score: String(score),
  });
  return [payment.paymentId, payment.creationTransactionId, String(score), modelVersion, modelDigest, reportHash];
}

export async function openPaymentClients() {
  const clients = [];
  const close = () => {
    for (const client of clients) client.close();
  };
  async function open(org, role) {
    const client = await connectBank(org, role);
    clients.push(client);
    return client;
  }
  try {
    const a = { admin: await open(1, "account-admin"), assessor: await open(1, "risk-assessor"), reviewer: await open(1, "reviewer") };
    const b = { admin: await open(2, "account-admin"), assessor: await open(2, "risk-assessor"), reviewer: await open(2, "reviewer") };
    const operator = await open(1, "payment-operator");
    return { a, b, operator, close };
  } catch (error) {
    close();
    throw error;
  }
}

export async function createPayment(clients, scope, { senderBalance = "100000", receiverBalance = "25000", amount = "30000" } = {}) {
  const prefix = fixturePrefix(scope);
  const { a, b, operator } = clients;
  const openings = await Promise.all([
    a.admin.submit("CreateAccount", `${prefix}-a`, senderBalance),
    b.admin.submit("CreateAccount", `${prefix}-b`, receiverBalance),
  ]);
  await Promise.all([b.admin.observeCommit(openings[0].status), a.admin.observeCommit(openings[1].status)]);
  const reservation = await operator.submit("InitiatePayment",
    `${prefix}-pay`, openings[0].record.accountId, openings[1].record.accountId, amount);
  return { openings, reservation };
}
