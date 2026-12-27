import assert from "node:assert/strict";
import { createPayment, openPaymentClients, riskArguments } from "./payment-fixtures.mjs";

const rupees = (paise) => `${paise.padStart(3, "0").slice(0, -2)}.${paise.padStart(3, "0").slice(-2)}`;
function displayAccount(account) {
  return {
    accountId: account.accountId, ownerMSP: account.ownerMSP,
    paise: { balance: account.balancePaise, reserved: account.reservedPaise, available: account.availableBalancePaise },
    INR: {
      balance: rupees(account.balancePaise), reserved: rupees(account.reservedPaise),
      available: rupees(account.availableBalancePaise),
    },
  };
}

const validated = ({ status }) => ({
  outcome: "VALID", transactionId: status.transactionId, block: status.blockNumber.toString(),
});

const clients = await openPaymentClients();
try {
  const { a, b } = clients;
  for (const scenario of [
    { name: "A — normal payment", scope: "normal", scores: [1200, 2300], final: "SETTLED" },
    { name: "B — suspicious payment approved", scope: "approved", scores: [1200, 6000], final: "SETTLED" },
    { name: "C — suspicious payment rejected", scope: "rejected", scores: [8800, 7600], final: "REJECTED" },
  ]) {
    const { openings, reservation } = await createPayment(clients, scenario.scope);
    const payment = reservation.record;
    const steps = [];
    const sample = async (label, result, expected, detail = {}) => {
      assert.equal(result.record.status, expected);
      await a.admin.observeCommit(result.status);
      const [sender, receiver] = await Promise.all([
        a.admin.evaluate("GetAccount", payment.senderAccountId),
        a.admin.evaluate("GetAccount", payment.receiverAccountId),
      ]);
      steps.push({
        step: label, state: expected, ...detail, ...validated(result),
        accounts: [displayAccount(sender), displayAccount(receiver)],
      });
      return { sender, receiver };
    };

    await sample("Reserve payment", reservation, "AWAITING_ASSESSMENTS");
    const first = await a.assessor.submit("SubmitRiskAssessment", ...riskArguments(payment, a.assessor, scenario.scores[0]));
    await sample("Record Bank A synthetic assessment", first, "AWAITING_ASSESSMENTS", { riskScore: scenario.scores[0] });
    const second = await b.assessor.submit("SubmitRiskAssessment", ...riskArguments(payment, b.assessor, scenario.scores[1]));
    let balances = await sample("Record Bank B synthetic assessment", second,
      scenario.scope === "normal" ? "SETTLED" : "HOLD", { riskScore: scenario.scores[1] });

    if (scenario.scope === "approved") {
      const firstReview = await a.reviewer.submit("SubmitReviewDecision", payment.paymentId, "APPROVE", "VERIFIED_PAYMENT");
      const held = await sample("Bank A approves", firstReview, "HOLD");
      assert.equal(held.sender.reservedPaise, payment.amountPaise);
      const secondReview = await b.reviewer.submit("SubmitReviewDecision", payment.paymentId, "APPROVE", "VERIFIED_PAYMENT");
      balances = await sample("Bank B approves", secondReview, "SETTLED");
    } else if (scenario.scope === "rejected") {
      const rejection = await b.reviewer.submit("SubmitReviewDecision", payment.paymentId, "REJECT", "SUSPECTED_FRAUD");
      balances = await sample("Bank B rejects", rejection, "REJECTED");
    }
    const settled = scenario.final === "SETTLED";
    assert.equal(balances.sender.balancePaise, settled ? "70000" : "100000");
    assert.equal(balances.sender.reservedPaise, "0");
    assert.equal(balances.receiver.balancePaise, settled ? "55000" : "25000");
    console.log(JSON.stringify({
      scenario: scenario.name, evidence: "Synthetic scores for testing", paymentId: payment.paymentId,
      amountPaise: payment.amountPaise, amountINR: rupees(payment.amountPaise),
      opening: openings.map((opening) => ({ account: displayAccount(opening.record), ...validated(opening) })),
      steps,
    }, null, 2));
  }
} finally {
  clients.close();
}
