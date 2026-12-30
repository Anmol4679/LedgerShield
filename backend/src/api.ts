import express from "express";
import type { ErrorRequestHandler, Response } from "express";
import type { Pool } from "pg";
import type { Transaction } from "@hyperledger/fabric-gateway";
import { z, ZodError } from "zod";
import { CHANNEL } from "./database.js";
import { connectBank, connectReader, ledgerHeight } from "./fabric.js";
import { HttpError, limitRequests, localAuth } from "./http-auth.js";
import type { Principal, Role } from "./http-auth.js";
import { checkpoint } from "./projection.js";
import { decision, digest, id, identifier, paise, payment, positivePaise, reason, score, state, timestamp } from "./records.js";
import type { Account, Payment } from "./records.js";
import { attachResearch } from "./research.js";
import { attachDashboard } from "./dashboard.js";
import { attachDashboardDemo } from "./dashboard-demo.js";
import { attachMlReads } from "./ml-routes.js";
import { submissionResponse, submitOnce } from "./submissions.js";

const paging = {
  limit: z.string().regex(/^[1-9][0-9]{0,2}$/).transform(Number).pipe(z.number().max(100)).optional(),
  offset: z.string().regex(/^(0|[1-9][0-9]{0,6})$/).transform(Number).optional(),
};
const search = z.string().min(1).max(64).optional();
const directions = z.enum(["incoming", "outgoing"]).optional();
const paymentFilters = z.strictObject({ ...paging, q: search, direction: directions, status: state.optional(),
  from: timestamp.optional(), to: timestamp.optional(), sender: z.enum(["Org1MSP","Org2MSP"]).optional(), sort: z.enum(["newest","oldest","amount"]).optional() });
const accountFilters = z.strictObject({ ...paging, q: search });
const alertFilters = z.strictObject({ ...paging, status: z.enum(["HOLD", "SETTLED", "REJECTED","resolved"]).optional(), q: search, minScore:z.enum(["6000","8000"]).optional(), sort:z.enum(["newest","oldest"]).optional() });
const pageOnly = z.strictObject(paging);
const paymentBody = z.strictObject({ paymentId: id, senderAccountId: id, receiverAccountId: id, amountPaise: positivePaise,
  assessmentMode: z.enum(["ml","bootstrap"]).optional() });
const accountBody = z.strictObject({ accountId: id, openingBalancePaise: paise });
const assessmentBody = z.strictObject({
  paymentCreationTransactionId: digest, score, modelVersion: identifier, modelDigest: digest, reportHash: digest,
});
const reviewBody = z.strictObject({ decision, reasonCode: reason });
const requestKeySchema = z.string().regex(/^[A-Za-z0-9._-]{16,100}$/);

const participant = "(sender_msp=$2 OR receiver_msp=$2)";
const principal = (response: Response): Principal => response.locals.principal;
const page = ({ limit = 25, offset = 0 }: { limit?: number; offset?: number }) => ({ limit, offset });
function paged<T>(rows: T[], { limit, offset }: { limit: number; offset: number }) {
  return { items: rows.slice(0, limit), page: { limit, offset, nextOffset: rows.length > limit ? offset + limit : null } };
}

function accountView(value: Account) {
  return { ...value, availableBalancePaise: (BigInt(value.balancePaise) - BigInt(value.reservedPaise)).toString() };
}

export async function indexStatus(pool: Pool) {
  const [postgres, fabric] = await Promise.allSettled([
    checkpoint(pool),
    (async () => {
      const connection = await connectReader();
      try { return await ledgerHeight(connection); } finally { connection.close(); }
    })(),
  ]);
  const next = postgres.status === "fulfilled" ? BigInt(postgres.value.next_block) : null;
  const height = fabric.status === "fulfilled" ? fabric.value : null;
  const lag = height !== null && next !== null && height >= next ? height - next : null;
  return {
    postgres: postgres.status === "fulfilled" ? "up" : "down",
    fabricGateway: height === null ? "down" : "up",
    channel: CHANNEL,
    ledgerHeight: height?.toString() ?? null,
    nextBlock: next?.toString() ?? null,
    lastProcessedBlock: next !== null && next > 0n ? (next - 1n).toString() : null,
    lastProcessedAt: postgres.status === "fulfilled" ? postgres.value.processed_at : null,
    lagBlocks: lag?.toString() ?? null,
    caughtUp: lag === null ? null : lag === 0n,
    checkpointConsistent: height === null || next === null ? null : height >= next,
  };
}

export interface ApiOptions {
  pool: Pool;
  env?: NodeJS.ProcessEnv;
  readCommitCode?: (tx: Transaction) => Promise<number>;
}

export function createApi({ pool, env, readCommitCode }: ApiOptions) {
  const api = express.Router();
  api.use((_request, response, next) => {
    response.set("Cache-Control", "no-store");
    next();
  });
  api.use(limitRequests(600, (request) => request.socket.remoteAddress ?? "local"));
  api.use(localAuth(env));
  api.use(limitRequests(120, (_request, response) => principal(response).name));
  api.use(express.json({ limit: "16kb", strict: true }));

  async function visiblePayment(paymentId: string, actor: Principal) {
    const result = await pool.query<{ record: Payment }>(
      `SELECT record FROM payments WHERE channel=$1 AND ${participant} AND payment_id=$3`, [CHANNEL, actor.msp, paymentId]);
    if (!result.rows[0]) throw new HttpError(404, "PAYMENT_NOT_INDEXED_OR_NOT_VISIBLE", "Payment is unavailable in this projection.");
    return result.rows[0].record;
  }

  api.get("/accounts", async (request, response) => {
    const filter = accountFilters.parse(request.query);
    const p = page(filter);
    const { rows } = await pool.query<{ record: Account }>(`SELECT record FROM accounts WHERE channel=$1 AND owner_msp=$2
      AND ($3::text IS NULL OR strpos(account_id,$3)>0) ORDER BY account_id LIMIT $4 OFFSET $5`,
    [CHANNEL, principal(response).msp, filter.q ?? null, p.limit + 1, p.offset]);
    response.json(paged(rows.map((row) => accountView(row.record)), p));
  });
  api.get("/accounts/:id", async (request, response) => {
    const { rows: [found] } = await pool.query<{ record: Account }>(
      "SELECT record FROM accounts WHERE channel=$1 AND owner_msp=$2 AND account_id=$3",
      [CHANNEL, principal(response).msp, id.parse(request.params.id)]);
    if (!found) throw new HttpError(404, "ACCOUNT_NOT_INDEXED_OR_NOT_VISIBLE", "Account is unavailable in this projection.");
    response.json(accountView(found.record));
  });
  api.get("/payments", async (request, response) => {
    const f = paymentFilters.parse(request.query);
    const p = page(f);
    if (f.from && f.to && Date.parse(f.from) >= Date.parse(f.to)) throw new HttpError(400, "INVALID_RANGE", "The from timestamp must precede to.");
    const { rows } = await pool.query<{ record: Payment }>(`SELECT record FROM payments WHERE channel=$1 AND ${participant}
      AND ($3::text IS NULL OR status=$3)
      AND ($4::text IS NULL OR strpos(payment_id,$4)>0 OR strpos(sender_account_id,$4)>0 OR strpos(receiver_account_id,$4)>0)
      AND ($5::text IS NULL OR CASE WHEN $5='outgoing' THEN sender_msp=$2 ELSE receiver_msp=$2 END)
      AND ($6::timestamptz IS NULL OR created_at >= $6) AND ($7::timestamptz IS NULL OR created_at < $7)
      AND ($10::text IS NULL OR sender_msp=$10)
      ORDER BY CASE WHEN $11='amount' THEN amount_paise END DESC,
        CASE WHEN $11='oldest' THEN created_at END ASC, created_at DESC, payment_id LIMIT $8 OFFSET $9`,
    [CHANNEL, principal(response).msp, f.status ?? null, f.q ?? null, f.direction ?? null,
      f.from ?? null, f.to ?? null, p.limit + 1, p.offset, f.sender ?? null, f.sort ?? "newest"]);
    response.json(paged(rows.map(({ record }) => record), p));
  });
  api.get("/payments/:id", async (request, response) => {
    response.json(await visiblePayment(id.parse(request.params.id), principal(response)));
  });
  api.get("/payments/:id/history", async (request, response) => {
    const paymentId = id.parse(request.params.id);
    const p = page(pageOnly.parse(request.query));
    await visiblePayment(paymentId, principal(response));
    const result = await pool.query(`SELECT t.block_number AS "blockNumber",t.tx_position AS "transactionPosition",
      t.transaction_id AS "transactionId",t.ledger_timestamp AS timestamp,e.event_position AS "eventPosition",
      e.event_name AS event,e.payload FROM ledger_events e JOIN ledger_transactions t USING(channel,transaction_id)
      WHERE e.channel=$1 AND e.record_id=$2 AND e.event_name <> 'SyntheticAccountOpened'
      ORDER BY t.block_number,t.tx_position,e.event_position LIMIT $3 OFFSET $4`,
    [CHANNEL, paymentId, p.limit + 1, p.offset]);
    response.json(paged(result.rows, p));
  });
  for (const [route, table] of [["assessments","risk_assessments"], ["reviews","review_decisions"]] as const) {
    api.get(`/payments/:id/${route}`, async (request, response) => {
      const paymentId = id.parse(request.params.id);
      await visiblePayment(paymentId, principal(response));
      const result = await pool.query<{ record: object }>(`SELECT r.record,t.block_number AS "blockNumber",
        t.tx_position AS "transactionPosition" FROM ${table} r JOIN ledger_transactions t USING(channel,transaction_id)
        WHERE r.channel=$1 AND r.payment_id=$2 ORDER BY t.block_number,t.tx_position`, [CHANNEL, paymentId]);
      response.json({ items: result.rows.map(({ record, ...position }) => ({ ...record, ...position })) });
    });
  }
  api.get("/alerts", async (request, response) => {
    const filters = alertFilters.parse(request.query);
    const p = page(filters);
    const result = await pool.query(`SELECT a.payment_id AS "paymentId",hold_transaction_id AS "holdTransactionId",
      hold_block AS "holdBlock",risk_scores AS "riskScores",a.status,resolution_transaction_id AS "resolutionTransactionId",
      sender_account_id AS "senderAccountId",receiver_account_id AS "receiverAccountId",p.policy_version AS "policyVersion",
      COALESCE((SELECT jsonb_agg(jsonb_build_object('bank',j.msp,'state',j.state,
        'modelVersion',m.report->>'modelVersion','reportHash',m.report_hash,
        'observedIndicators',m.observed_indicators,'assessmentTransactionId',j.assessment_tx) ORDER BY j.msp)
        FROM ledgershield_offchain.ml_jobs j JOIN ledgershield_offchain.ml_prepared_reports m USING(channel,payment_id,msp)
        WHERE j.channel=a.channel AND j.payment_id=a.payment_id),'[]'::jsonb) AS "mlAssessments",
      opened_at AS "openedAt" FROM fraud_alerts a JOIN payments p USING(channel,payment_id)
      WHERE a.channel=$1 AND ${participant} AND ($3::text IS NULL OR a.status=$3 OR ($3='resolved' AND a.status<>'HOLD'))
        AND ($6::text IS NULL OR strpos(a.payment_id,$6)>0 OR strpos(sender_account_id,$6)>0 OR strpos(receiver_account_id,$6)>0)
        AND ($7::int IS NULL OR greatest((risk_scores->>'Org1MSP')::int,(risk_scores->>'Org2MSP')::int)>=$7)
      ORDER BY CASE WHEN $8='oldest' THEN opened_at END ASC,opened_at DESC,a.payment_id LIMIT $4 OFFSET $5`,
    [CHANNEL, principal(response).msp, filters.status ?? null, p.limit + 1, p.offset, filters.q ?? null,filters.minScore ?? null,filters.sort ?? "newest"]);
    response.json(paged(result.rows, p));
  });
  api.get("/ledger/status", async (_request, response) => {
    const result = await indexStatus(pool);
    response.status(result.postgres === "up" && result.fabricGateway === "up" && result.checkpointConsistent ? 200 : 503).json(result);
  });
  api.get("/dashboard/summary", async (_request, response) => {
    const result = await pool.query(`SELECT status,count(*)::text AS count, sum(amount_paise)::text AS "amountPaise"
      FROM payments WHERE channel=$1 AND ${participant} GROUP BY status ORDER BY status`,
    [CHANNEL, principal(response).msp]);
    response.json({ byStatus: result.rows });
  });

  api.get("/demo/health", async (_request,response) => {
    const results = await Promise.allSettled([
      indexStatus(pool),
      pool.query<{fresh:boolean}>(`SELECT observed_at > now()-interval '20 seconds' AS fresh
        FROM indexer_heartbeat WHERE channel=$1`, [CHANNEL]),
      pool.query<{fresh:boolean}>(`SELECT heartbeat > now()-interval '30 seconds' AS fresh
        FROM ledgershield_offchain.ml_worker_status WHERE channel=$1`, [CHANNEL]),
      (async () => {
        const result = await fetch("http://127.0.0.1:8000/v1/models", {signal:AbortSignal.timeout(2500),redirect:"error"});
        if (!result.ok) return false;
        const model = z.object({available:z.boolean(),modelDigest:digest.optional()}).parse(await result.json());
        const pin = (env ?? process.env).LS_ML_TRUSTED_MODEL_SHA256;
        return model.available && (pin === undefined || pin === model.modelDigest);
      })(),
    ]);
    const [status,indexer,worker,inference] = results;
    const current = status.status==="fulfilled" ? status.value : null;
    response.json({express:true,postgres:current?.postgres==="up",fabric:current?.fabricGateway==="up",
      indexer:indexer.status==="fulfilled" && indexer.value.rows[0]?.fresh===true && current?.caughtUp===true,
      worker:worker.status==="fulfilled" && worker.value.rows[0]?.fresh===true,
      inference:inference.status==="fulfilled" && inference.value===true});
  });

  attachMlReads(api, pool, visiblePayment);
  attachDashboard(api,pool);
  attachResearch(api);
  attachDashboardDemo(api,pool,env);

  function write(path: string, role: Role, transaction: string,
    args: (value: unknown, paymentId?: string) => string[], hasPayment = false) {
    api.post(path, async (request, response) => {
      const actor = principal(response);
      if (actor.role !== role) throw new HttpError(403, "ROLE_REQUIRED", "This demo principal is not authorized for that action.");
      const key = requestKeySchema.parse(request.get("idempotency-key"));
      const paymentId = hasPayment ? id.parse(request.params.id) : undefined;
      const parameters = args(request.body, paymentId);
      const mode = transaction === "InitiatePayment" ? paymentBody.parse(request.body).assessmentMode : undefined;
      if (mode === "ml" && (env ?? process.env).LS_ML_AUTOMATION !== "1") {
        throw new HttpError(503,"ML_AUTOMATION_DISABLED","Automatic synthetic assessments are disabled.");
      }
      if (mode && !parameters[0].startsWith(mode === "ml" ? "syn-ml-" : "syn-bootstrap-")) {
        throw new HttpError(400,"FIXTURE_PREFIX_REQUIRED","Use the synthetic payment prefix for the selected assessment mode.");
      }
      const bank = await connectBank(actor.org, actor.role);
      try {
        const mutation = { name: transaction, args: parameters,
          enrollment: mode ? { paymentId: parameters[0], mode } : undefined, beforeSubmit: paymentId ? async () => {
          let value: unknown;
          try { value = await bank.evaluate("GetPayment", paymentId); }
          catch (error) {
            if (error instanceof Error && /NOT_FOUND/.test(error.message)) {
              throw new HttpError(404, "PAYMENT_NOT_FOUND", "No matching Fabric payment.");
            }
            throw new HttpError(503, "FABRIC_PRECHECK_FAILED", "Fabric could not verify the payment participant.");
          }
          const current = payment.parse(value);
          if (current.senderMSP !== actor.msp && current.receiverMSP !== actor.msp) {
            throw new HttpError(403, "PARTICIPANT_REQUIRED", "Only a participating bank may perform this action.");
          }
          if (transaction === "SubmitRiskAssessment") {
            const { rows: [registered] } = await pool.query<{ mode: string }>(
              "SELECT mode FROM ledgershield_offchain.assessment_enrollments WHERE channel=$1 AND reservation_tx=$2 AND payment_id=$3",
              [CHANNEL,current.creationTransactionId,paymentId]);
            if (registered?.mode !== "bootstrap") {
              throw new HttpError(403,"MANUAL_ASSESSMENT_DISABLED","Manual scores are restricted to explicit synthetic bootstrap fixtures.");
            }
          }
        } : undefined };
        const outcome = await submitOnce(pool, bank, actor.name, key, mutation, readCommitCode);
        const result = await submissionResponse(pool, outcome);
        response.status(result.status).json(result.body);
      } finally { bank.close(); }
    });
  }

  write("/accounts", "account-admin", "CreateAccount", (raw) => {
    const value = accountBody.parse(raw);
    return [value.accountId, value.openingBalancePaise];
  });
  write("/payments", "payment-operator", "InitiatePayment", (raw) => {
    const value = paymentBody.parse(raw);
    return [value.paymentId, value.senderAccountId, value.receiverAccountId, value.amountPaise];
  });
  write("/payments/:id/assessments", "risk-assessor", "SubmitRiskAssessment", (raw, paymentId) => {
    const value = assessmentBody.parse(raw);
    return [id.parse(paymentId), value.paymentCreationTransactionId, String(value.score), value.modelVersion, value.modelDigest, value.reportHash];
  }, true);
  write("/payments/:id/reviews", "reviewer", "SubmitReviewDecision", (raw, paymentId) => {
    const value = reviewBody.parse(raw);
    return [id.parse(paymentId), value.decision, value.reasonCode];
  }, true);

  api.use((_request, _response, next) => next(new HttpError(404, "ROUTE_NOT_FOUND", "API route not found.")));
  const errorHandler: ErrorRequestHandler = (error, _request, response, _next) => {
    if (error instanceof HttpError) {
      response.status(error.status).json({ error: { code: error.code, message: error.message } });
    } else if (error instanceof ZodError) {
      response.status(400).json({ error: { code: "INVALID_REQUEST", message: "Check request fields and value formats." } });
    } else if (error?.type === "entity.too.large") {
      response.status(413).json({ error: { code: "PAYLOAD_TOO_LARGE", message: "Maximum request size is 16 KiB." } });
    } else if (error?.type === "entity.parse.failed") {
      response.status(400).json({ error: { code: "INVALID_JSON", message: "Request body must be valid JSON." } });
    } else {
      console.error("A LedgerShield API dependency failed.");
      response.status(503).json({ error: { code: "SERVICE_UNAVAILABLE", message: "Retry with the same idempotency key for write requests." } });
    }
  };
  api.use(errorHandler);
  return api;
}
