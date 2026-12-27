import { access, writeFile } from "node:fs/promises";
import { createPayment, openPaymentClients } from "./payment-fixtures.mjs";

const paymentId = process.argv[2];
if (!paymentId || !/^syn-demo-[a-f0-9]{16}-pay$/.test(paymentId)) {
  throw new Error("Supply the payment ID of an existing synthetic Phase 2A demo");
}
const output = process.env.LEDGERSHIELD_LEGACY_BASELINE ??
  new URL("../../.fabric/phase2b-baseline.json", import.meta.url);
try {
  await access(output);
  throw new Error("A legacy snapshot already exists. Preserve it and select a new path if needed.");
} catch (error) {
  if (error.code !== "ENOENT") throw error;
}

const clients = await openPaymentClients();
try {
  const { a, b } = clients;
  const existing = await a.admin.evaluate("GetPayment", paymentId);
  if (existing.schemaVersion !== 1 || existing.status !== "AWAITING_ASSESSMENTS") {
    throw new Error("Expected a pending Phase 2A payment");
  }
  const [sender, receiver] = await Promise.all([
    a.admin.evaluate("GetAccount", existing.senderAccountId),
    b.admin.evaluate("GetAccount", existing.receiverAccountId),
  ]);
  const { reservation: { record: controlled } } = await createPayment(clients, "upgrade", {
    senderBalance: "10000", receiverBalance: "5000", amount: "3000",
  });
  if (controlled.schemaVersion !== 1) throw new Error("The control fixture must be created before the upgrade");
  await writeFile(output, JSON.stringify({ existing, sender, receiver, controlled }, null, 2) + "\n",
    { flag: "wx", mode: 0o600 });
  console.log(`Captured ${existing.paymentId} and created compatibility fixture ${controlled.paymentId}.`);
} finally {
  clients.close();
}
