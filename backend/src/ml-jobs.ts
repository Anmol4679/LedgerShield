import type { Pool } from "pg";
import type { Transaction } from "@hyperledger/fabric-gateway";
import { StatusCode } from "@hyperledger/fabric-gateway";
import { z } from "zod";
import { setTimeout as delay } from "node:timers/promises";
import { CHANNEL, inTransaction } from "./database.js";
import { connectBank } from "./fabric.js";
import { committedReservation, historicalContext, immutableTerms, MlFailure } from "./ml-context.js";
import { inferenceClient, preparedIntegrity } from "./ml-inference.js";
import type { PreparedReport } from "./ml-inference.js";
import { payment, riskAssessment } from "./records.js";
import type { Organization, RiskAssessment } from "./records.js";
import { reportSchema, verifyReport } from "./reports.js";
import { submitOnce } from "./submissions.js";

type Job = { payment_id: string; msp: Organization; reservation_tx: string; state: string;
  failures: number; submission_attempt: number; assessment_tx: string | null };
const maxFailures = 20;
const key = (job: Job) => [CHANNEL, job.payment_id, job.msp];

async function schedule(pool: Pool) {
  await pool.query(`INSERT INTO ledgershield_offchain.ml_jobs (channel,payment_id,msp,reservation_tx)
    SELECT e.channel,e.payment_id,b.msp,e.reservation_tx
    FROM ledgershield_offchain.assessment_enrollments e JOIN payments p
      ON p.channel=e.channel AND p.payment_id=e.payment_id AND p.creation_tx=e.reservation_tx
    JOIN ledger_transactions t ON t.channel=e.channel AND t.transaction_id=e.reservation_tx
    JOIN indexer_checkpoints c ON c.channel=t.channel AND c.next_block > t.block_number
    CROSS JOIN LATERAL (VALUES(p.sender_msp),(p.receiver_msp)) AS b(msp)
    WHERE e.channel=$1 AND e.mode='ml'
    ON CONFLICT (channel,payment_id,msp) DO NOTHING`, [CHANNEL]);
}

export async function preparedReport(pool: Pool, paymentId: string, msp: Organization): Promise<PreparedReport | undefined> {
  const { rows: [row] } = await pool.query<PreparedReport>(`SELECT report, canonical, report_hash AS "reportHash",
    context_digest AS "contextDigest", observed_indicators AS "observedIndicators",
    feature_values AS "featureValues", context_ms AS "contextMs", inference_ms AS "inferenceMs", feature_ms AS "featureMs", prediction_ms AS "predictionMs"
    FROM ledgershield_offchain.ml_prepared_reports WHERE channel=$1 AND payment_id=$2 AND msp=$3`, [CHANNEL,paymentId,msp]);
  return row;
}

async function storePrepared(pool: Pool, job: Job, value: PreparedReport) {
  await inTransaction(pool, async (db) => {
    await db.query(`INSERT INTO ledgershield_offchain.ml_prepared_reports
      (channel,payment_id,msp,report,canonical,report_hash,context_digest,observed_indicators,context_ms,inference_ms,feature_ms,prediction_ms,feature_values)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
    [...key(job), value.report, value.canonical, value.reportHash, value.contextDigest, JSON.stringify(value.observedIndicators),
      value.contextMs, value.inferenceMs, value.featureMs, value.predictionMs, value.featureValues ?? null]);
    await db.query(`UPDATE ledgershield_offchain.ml_jobs SET state='PREPARED'
      WHERE channel=$1 AND payment_id=$2 AND msp=$3`, key(job));
  });
}

async function finalize(pool: Pool, job: Job, prepared: PreparedReport, assessment: RiskAssessment) {
  if (!verifyReport(prepared.report, assessment)) throw new MlFailure("CONFLICTING_ASSESSMENT", true);
  await inTransaction(pool, async (db) => {
    await db.query(`INSERT INTO ledgershield_offchain.assessment_reports
      (channel,payment_id,assessor_msp,assessment_tx,report_hash,format_version,report)
      VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (channel,payment_id,assessor_msp) DO NOTHING`,
    [...key(job), assessment.transactionId, prepared.reportHash, prepared.report.format, prepared.report]);
    const archived = await db.query(`SELECT 1 FROM ledgershield_offchain.assessment_reports
      WHERE channel=$1 AND payment_id=$2 AND assessor_msp=$3 AND assessment_tx=$4 AND report_hash=$5 AND report=$6::jsonb`,
    [...key(job), assessment.transactionId, prepared.reportHash, JSON.stringify(prepared.report)]);
    if (!archived.rowCount) throw new MlFailure("CONFLICTING_REPORT_ARCHIVE", true);
    await db.query(`UPDATE ledgershield_offchain.ml_jobs SET state='VERIFIED',assessment_tx=$4,
      finished_at=clock_timestamp(),error_code=NULL WHERE channel=$1 AND payment_id=$2 AND msp=$3`,
    [...key(job),assessment.transactionId]);
  });
}

type WorkerOptions = { infer: ReturnType<typeof inferenceClient>; readCommitCode?: (tx: Transaction) => Promise<number> };

async function processJob(pool: Pool, job: Job, options: WorkerOptions) {
  const bank = await connectBank(job.msp === "Org1MSP" ? 1 : 2, "risk-assessor");
  try {
    if (bank.mspID !== job.msp) throw new MlFailure("ASSESSOR_IDENTITY_MISMATCH", true);
    const current = payment.parse(await bank.evaluate("GetPayment",job.payment_id));
    const terms = immutableTerms(current);
    if (terms.creationTransactionId !== job.reservation_tx || ![terms.senderMSP, terms.receiverMSP].includes(job.msp)) {
      throw new MlFailure("PAYMENT_PROVENANCE_MISMATCH", true);
    }
    const existing = async () => z.array(riskAssessment).parse(await bank.evaluate("GetRiskAssessments",job.payment_id))
      .find((record) => record.assessorMSP === job.msp);
    let report = await preparedReport(pool, job.payment_id, job.msp);
    if (report) {
      report.report = reportSchema.parse(report.report);
      if (!preparedIntegrity(report)) throw new MlFailure("PREPARED_REPORT_TAMPERED", true);
    }
    const already = await existing();
    if (already) {
      if (!report) throw new MlFailure("CONFLICTING_ASSESSMENT", true);
      await finalize(pool,job,report,already);
      return;
    }
    if (current.status !== "AWAITING_ASSESSMENTS") throw new MlFailure("PAYMENT_NO_LONGER_AWAITING", true);
    if (!report) {
      const started = performance.now();
      const { cutoff, hash } = await committedReservation(bank,terms);
      const context = await historicalContext(pool,terms,cutoff,hash);
      const contextMs = performance.now() - started;
      report = { ...await options.infer(context, job.msp), contextMs };
      await storePrepared(pool,job,report);
    }
    const requestKey = `ml:${job.payment_id}:${job.submission_attempt}`;
    const result = await submitOnce(pool,bank,`ml:${job.msp}`,requestKey,{
      name:"SubmitRiskAssessment",
      args:[job.payment_id,job.reservation_tx,String(report.report.score),report.report.modelVersion,report.report.modelDigest,report.reportHash],
      async onRecorded(db, transactionId) {
        await db.query(`UPDATE ledgershield_offchain.ml_jobs SET assessment_tx=$4
          WHERE channel=$1 AND payment_id=$2 AND msp=$3`, [...key(job),transactionId]);
      },
    },options.readCommitCode);
    if (result.outcome === "VALID" || result.outcome === "UNKNOWN") {
      await pool.query(`UPDATE ledgershield_offchain.ml_jobs SET state='SUBMITTED' WHERE channel=$1 AND payment_id=$2 AND msp=$3`, key(job));
      const committed = await existing();
      if (!committed) throw new MlFailure(result.outcome === "UNKNOWN" ? "FABRIC_OUTCOME_UNKNOWN" : "FABRIC_READ_PENDING");
      await finalize(pool,job,report,committed);
      return;
    }
    if (result.validation_code === StatusCode.MVCC_READ_CONFLICT || result.error_code === "ENDORSEMENT_FAILED") {
      // This attempt is definitively invalid or never submitted. Only then may a fresh proposal be made.
      await pool.query(`UPDATE ledgershield_offchain.ml_jobs SET submission_attempt=submission_attempt+1,state='PREPARED'
        WHERE channel=$1 AND payment_id=$2 AND msp=$3`, key(job));
      throw new MlFailure(result.validation_code === StatusCode.MVCC_READ_CONFLICT ? "MVCC_READ_CONFLICT" : "ENDORSEMENT_FAILED");
    }
    const committed = await existing();
    if (committed) {
      await finalize(pool,job,report,committed);
      return;
    }
    throw new MlFailure(result.error_code ?? "FABRIC_COMMIT_INVALID",
      result.error_code !== "DUPLICATE_ASSESSMENT" && result.error_code !== "INVALID_PAYMENT_STATE");
  } finally { bank.close(); }
}

export async function runAssessmentTick(pool: Pool, options: WorkerOptions) {
  const lock = await pool.connect();
  let broken = false;
  const lost = () => { broken = true; };
  lock.on("error", lost);
  try {
    const result = await lock.query<{ acquired: boolean }>("SELECT pg_try_advisory_lock(17423,4042) AS acquired");
    if (!result.rows[0].acquired) return false;
    try {
      await schedule(pool);
      const { rows: [job] } = await pool.query<Job>(`SELECT * FROM ledgershield_offchain.ml_jobs
        WHERE channel=$1 AND state IN ('PENDING','PREPARED','SUBMITTED') AND next_run <= clock_timestamp()
        ORDER BY next_run,payment_id,msp LIMIT 1`, [CHANNEL]);
      if (!job) {
        await heartbeat(pool,"IDLE");
        return false;
      }
      await heartbeat(pool,"PROCESSING");
      try {
        await processJob(pool,job,options);
        await heartbeat(pool,"VERIFIED");
        console.info(JSON.stringify({ event:"ml_job_verified",paymentId:job.payment_id,msp:job.msp }));
      } catch (error) {
        const failure = error instanceof MlFailure ? error : new MlFailure("WORKER_DEPENDENCY");
        const terminal = failure.permanent || job.failures + 1 >= maxFailures;
        const nextState = failure.code.startsWith("CONFLICTING_") ? "CONFLICT" : "FAILED";
        await pool.query(`UPDATE ledgershield_offchain.ml_jobs
          SET failures=failures+1,error_code=$4,
            next_run=clock_timestamp()+$5::integer*interval '1 second',
            state=CASE WHEN $6 THEN $7 ELSE state END,
            finished_at=CASE WHEN $6 THEN clock_timestamp() ELSE NULL END
          WHERE channel=$1 AND payment_id=$2 AND msp=$3 AND state <> 'VERIFIED'`,
        [...key(job),failure.code,Math.min(15,2 ** Math.min(job.failures,4)),terminal,nextState]);
        await heartbeat(pool,failure.code);
        console.warn(JSON.stringify({ event:"ml_job_error",paymentId:job.payment_id,msp:job.msp,code:failure.code,terminal }));
      }
      return true;
    } finally {
      if (!broken) await lock.query("SELECT pg_advisory_unlock(17423,4042)").catch(lost);
    }
  } finally {
    lock.release(broken);
    lock.off("error",lost);
  }
}

async function heartbeat(pool: Pool, result: string) {
  await pool.query(`INSERT INTO ledgershield_offchain.ml_worker_status VALUES ($1,clock_timestamp(),$2)
    ON CONFLICT (channel) DO UPDATE SET heartbeat=EXCLUDED.heartbeat,last_result=EXCLUDED.last_result`, [CHANNEL,result]);
}

export async function workerStatus(pool: Pool) {
  const [jobs, worker, waiting] = await Promise.all([
    pool.query("SELECT state,count(*)::int AS count FROM ledgershield_offchain.ml_jobs WHERE channel=$1 GROUP BY state ORDER BY state",[CHANNEL]),
    pool.query("SELECT heartbeat,last_result FROM ledgershield_offchain.ml_worker_status WHERE channel=$1",[CHANNEL]),
    pool.query(`SELECT count(*)::int AS count FROM ledgershield_offchain.assessment_enrollments e
      JOIN ledgershield_offchain.api_submissions s ON s.transaction_id=e.reservation_tx
      WHERE e.channel=$1 AND e.mode='ml' AND s.outcome='VALID'
      AND NOT EXISTS (SELECT 1 FROM ledgershield_offchain.ml_jobs j WHERE j.channel=e.channel AND j.reservation_tx=e.reservation_tx)`,[CHANNEL]),
  ]);
  return { jobs: jobs.rows, worker:worker.rows[0] ?? null, waitingForIndex:waiting.rows[0].count };
}

export async function resumeAssessment(pool: Pool, paymentId: string) {
  const result = await pool.query(`UPDATE ledgershield_offchain.ml_jobs j
    SET state=CASE WHEN assessment_tx IS NOT NULL THEN 'SUBMITTED'
      WHEN EXISTS (SELECT 1 FROM ledgershield_offchain.ml_prepared_reports r
        WHERE r.channel=j.channel AND r.payment_id=j.payment_id AND r.msp=j.msp) THEN 'PREPARED' ELSE 'PENDING' END,
      failures=0,next_run=clock_timestamp(),finished_at=NULL
    WHERE j.channel=$1 AND j.payment_id=$2 AND j.state='FAILED'
      AND j.error_code=ANY($3::text[])`, [CHANNEL,paymentId,
    ["ML_UNAVAILABLE","WORKER_DEPENDENCY","PROJECTION_INCOMPLETE","FABRIC_OUTCOME_UNKNOWN",
      "FABRIC_READ_PENDING","MVCC_READ_CONFLICT","ENDORSEMENT_FAILED","DUPLICATE_ASSESSMENT","INVALID_PAYMENT_STATE"]]);
  return result.rowCount;
}

export async function runAssessmentWorker(pool: Pool, signal: AbortSignal, env = process.env) {
  if (env.LS_ML_AUTOMATION !== "1") throw new Error("ML automation must be explicitly enabled");
  const infer = inferenceClient(env);
  while (!signal.aborted) {
    try { if (await runAssessmentTick(pool,{infer})) continue; }
    catch { console.warn(JSON.stringify({event:"ml_worker_dependency_unavailable"})); }
    await delay(1000,undefined,{signal}).catch(() => {});
  }
}
