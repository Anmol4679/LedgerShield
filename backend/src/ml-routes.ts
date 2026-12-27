import type { Router } from "express";
import type { Pool } from "pg";
import { z } from "zod";
import { CHANNEL } from "./database.js";
import { connectBank } from "./fabric.js";
import { HttpError } from "./http-auth.js";
import type { Principal } from "./http-auth.js";
import { committedReservation, historicalContext, immutableTerms } from "./ml-context.js";
import { preparedIntegrity } from "./ml-inference.js";
import { preparedReport, workerStatus } from "./ml-jobs.js";
import { id, org, payment, riskAssessment } from "./records.js";
import type { Payment } from "./records.js";
import { reportSchema, verifyReport } from "./reports.js";

export function attachMlReads(api: Router, pool: Pool, visible: (id: string, actor: Principal) => Promise<Payment>) {
  api.get("/ml/status", async (_request,response) => {
    if (response.locals.principal.role !== "reviewer") throw new HttpError(403,"ROLE_REQUIRED","A reviewer credential is required.");
    response.json(await workerStatus(pool));
  });

  api.get("/payments/:id/risk-reports", async (request,response) => {
    const actor: Principal = response.locals.principal;
    const paymentId = id.parse(request.params.id);
    await visible(paymentId,actor);
    const result = await pool.query(`SELECT j.msp,j.state,j.error_code AS "errorCode",j.failures,
      j.assessment_tx AS "assessmentTransactionId",j.created_at AS "createdAt",j.finished_at AS "finishedAt",
      EXTRACT(EPOCH FROM (j.finished_at - t.ledger_time))*1000 AS "endToEndMs"
      FROM ledgershield_offchain.ml_jobs j
      JOIN ledger_transactions t ON t.channel=j.channel AND t.transaction_id=j.reservation_tx
      WHERE j.channel=$1 AND j.payment_id=$2 ORDER BY j.msp`, [CHANNEL,paymentId]);
    const bank = await connectBank(actor.org,actor.role);
    try {
      const terms = immutableTerms(payment.parse(await bank.evaluate("GetPayment",paymentId)));
      if (![terms.senderMSP,terms.receiverMSP].includes(actor.msp)) {
        throw new HttpError(404,"PAYMENT_NOT_INDEXED_OR_NOT_VISIBLE","Payment is unavailable to this principal.");
      }
      const assessments = z.array(riskAssessment).parse(await bank.evaluate("GetRiskAssessments",paymentId));
      const items = await Promise.all(result.rows.map(async (job) => {
        const prepared = await preparedReport(pool,paymentId,org.parse(job.msp));
        const assessment = assessments.find((entry) => entry.assessorMSP === job.msp);
        const parsed = reportSchema.safeParse(prepared?.report);
        const integrity = prepared && parsed.success ? preparedIntegrity({...prepared,report:parsed.data}) : false;
        const verification = !prepared ? "UNAVAILABLE" : !integrity ? "MISMATCH" : !assessment ? "AWAITING_COMMIT"
          : verifyReport(parsed.data!,assessment) ? "VERIFIED" : "MISMATCH";
        return { ...job, ...prepared, verification, onChainReportHash: assessment?.reportHash ?? null,
          commitState: assessment ? "COMMITTED" : job.state === "SUBMITTED" ? "UNKNOWN" : "NOT_CONFIRMED" };
      }));
      response.json({ items });
    } finally { bank.close(); }
  });

  api.get("/payments/:id/graph", async (request,response) => {
    const actor: Principal = response.locals.principal;
    const terms = immutableTerms(await visible(id.parse(request.params.id),actor));
    const bank = await connectBank(actor.org,actor.role);
    try {
      const { cutoff,hash } = await committedReservation(bank,terms);
      const context = await historicalContext(pool,terms,cutoff,hash);
      const endpoints = [terms.senderAccountId,terms.receiverAccountId];
      const items = context.history.filter((edge) =>
        (edge.senderMSP === actor.msp || edge.receiverMSP === actor.msp)
        && (endpoints.includes(edge.senderAccountId) || endpoints.includes(edge.receiverAccountId)));
      response.json({ cutoff, items });
    } finally { bank.close(); }
  });
}
