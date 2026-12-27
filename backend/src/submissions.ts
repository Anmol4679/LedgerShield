import { createHash } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { StatusCode } from "@hyperledger/fabric-gateway";
import type { Transaction } from "@hyperledger/fabric-gateway";
import { CHANNEL, inTransaction } from "./database.js";
import { transactionValidation } from "./fabric.js";
import type { BankConnection } from "./fabric.js";
import { HttpError } from "./http-auth.js";

interface Submission {
  transaction_id: string;
  request_hash: string;
  outcome: "UNKNOWN" | "VALID" | "INVALID" | "REJECTED";
  validation_code: number | null;
  error_code: string | null;
}
type Mutation = {
  name: string; args: string[]; beforeSubmit?: () => Promise<void>;
  enrollment?: { paymentId: string; mode: "ml" | "bootstrap" };
  onRecorded?: (db: PoolClient, txId: string) => Promise<void>;
};

const rejectionCodes = new Set([
  "FORBIDDEN", "NOT_FOUND", "INVALID_IDENTIFIER", "INVALID_AMOUNT", "DUPLICATE_ACCOUNT",
  "DUPLICATE_PAYMENT", "SELF_TRANSFER", "DISTINCT_BANKS_REQUIRED", "INSUFFICIENT_FUNDS", "INVALID_SCORE",
  "INVALID_HASH", "INVALID_MODEL_VERSION", "PAYMENT_BINDING_MISMATCH", "INVALID_PAYMENT_STATE",
  "DUPLICATE_ASSESSMENT", "DUPLICATE_REVIEW", "INVALID_DECISION", "INVALID_REASON", "BALANCE_LIMIT",
]);

function proposalError(error: unknown): string {
  if (typeof error !== "object" || !error || !("details" in error) || !Array.isArray(error.details)) {
    return "ENDORSEMENT_FAILED";
  }
  for (const entry of error.details) {
    const code = /\b([A-Z_]+):/.exec(String(entry?.message))?.[1];
    if (code && rejectionCodes.has(code)) return code;
  }
  return "ENDORSEMENT_FAILED";
}

async function submission(pool: Pool, principal: string, requestKey: string): Promise<Submission | undefined> {
  return (await pool.query<Submission>(
    "SELECT * FROM ledgershield_offchain.api_submissions WHERE principal=$1 AND request_key=$2",
    [principal, requestKey],
  )).rows[0];
}

async function mark(pool: Pool, row: Submission, outcome: Submission["outcome"], code: number | null, reason: string | null) {
  const result = await pool.query<Submission>(`UPDATE ledgershield_offchain.api_submissions
    SET outcome=$2,validation_code=$3,error_code=$4 WHERE transaction_id=$1 AND outcome='UNKNOWN' RETURNING *`,
  [row.transaction_id, outcome, code, reason]);
  if (result.rows[0]) return result.rows[0];
  return (await pool.query<Submission>("SELECT * FROM ledgershield_offchain.api_submissions WHERE transaction_id=$1",
    [row.transaction_id])).rows[0];
}

async function resolveExisting(pool: Pool, bank: BankConnection, row: Submission): Promise<Submission> {
  if (row.outcome !== "UNKNOWN") return row;
  // A missed submit or status response does not establish whether the transaction reached the ledger.
  let code: number;
  try { code = await transactionValidation(bank, row.transaction_id); } catch { return row; }
  return mark(pool, row, code === StatusCode.VALID ? "VALID" : "INVALID", code, null);
}

export async function submitOnce(
  pool: Pool, bank: BankConnection, principal: string, requestKey: string, mutation: Mutation,
  readCommitCode = async (tx: Transaction) =>
    (await (await tx.submit()).getStatus()).code as number,
) {
  const requestHash = createHash("sha256").update(JSON.stringify([mutation.name, mutation.args, ...(mutation.enrollment ? [mutation.enrollment.mode] : [])])).digest("hex");
  const recover = async (row: Submission) => {
    if (row.request_hash !== requestHash) throw new HttpError(409, "IDEMPOTENCY_KEY_REUSED", "Use a new key for a different operation.");
    return resolveExisting(pool, bank, row);
  };
  const existing = await submission(pool, principal, requestKey);
  if (existing) return recover(existing);

  await mutation.beforeSubmit?.();
  const proposal = bank.contract.newProposal(mutation.name, { arguments: mutation.args });
  const row = await inTransaction(pool, async (db) => {
    const inserted = await db.query<Submission>(`INSERT INTO ledgershield_offchain.api_submissions
      (principal,request_key,request_hash,transaction_id) VALUES ($1,$2,$3,$4) ON CONFLICT (principal,request_key)
      DO NOTHING RETURNING *`, [principal, requestKey, requestHash, proposal.getTransactionId()]);
    const created = inserted.rows[0];
    if (created && mutation.enrollment) {
      await db.query(`INSERT INTO ledgershield_offchain.assessment_enrollments VALUES ($1,$2,$3,$4)`,
        [CHANNEL, created.transaction_id, mutation.enrollment.paymentId, mutation.enrollment.mode]);
    }
    if (created) await mutation.onRecorded?.(db, created.transaction_id);
    return created;
  });
  if (!row) {
    const winner = await submission(pool, principal, requestKey);
    if (!winner) throw new Error("Submission key disappeared");
    return recover(winner);
  }

  let endorsed;
  try { endorsed = await proposal.endorse(); } catch (error) {
    return mark(pool, row, "REJECTED", null, proposalError(error));
  }
  let code: number;
  try { code = await readCommitCode(endorsed); } catch {
    return row;
  }
  // If SQL becomes unavailable here, the preserved UNKNOWN row is reconciled on the next request.
  return mark(pool, row, code === StatusCode.VALID ? "VALID" : "INVALID", code, null);
}

export async function submissionResponse(pool: Pool, row: Submission) {
  const { transaction_id: transactionId, validation_code: validationCode } = row;
  if (row.outcome === "VALID") {
    const indexed = (await pool.query(
      "SELECT 1 FROM ledger_transactions WHERE channel=$1 AND transaction_id=$2", [CHANNEL, transactionId])).rowCount;
    return { status: 201, body: { transactionId, outcome: "VALID", validationCode,
      projection: indexed ? "INDEXED" : "AWAITING_INDEXING" } };
  }
  if (row.outcome === "UNKNOWN") return { status: 202, body: { transactionId, outcome: "UNKNOWN",
    code: "COMMIT_OUTCOME_UNKNOWN", guidance: "Reuse the same idempotency key and request to reconcile this transaction." } };
  if (row.outcome === "INVALID") return { status: 409, body: { transactionId, outcome: "INVALID", validationCode,
    code: validationCode === StatusCode.MVCC_READ_CONFLICT ? "MVCC_READ_CONFLICT" : "FABRIC_COMMIT_INVALID" } };
  const code = row.error_code ?? "ENDORSEMENT_FAILED";
  const status = code === "FORBIDDEN" ? 403 : code === "NOT_FOUND" ? 404 : code === "ENDORSEMENT_FAILED" ? 503 : 422;
  return { status, body: { transactionId, outcome: "REJECTED", code } };
}
