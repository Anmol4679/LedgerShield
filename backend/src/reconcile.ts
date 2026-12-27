import { isDeepStrictEqual } from "node:util";
import type { Pool, PoolClient } from "pg";
import { CHANNEL, inTransaction } from "./database.js";
import { connectBank, ledgerHead } from "./fabric.js";
import { checkpoint } from "./projection.js";
import { account, payment, riskAssessment, reviewDecision } from "./records.js";
import { z } from "zod";

type Item = { key: string; record: object };
async function compare(db: PoolClient, table: string, key: string, expected: Item[]) {
  const { rows } = await db.query<Item>(`SELECT ${key} AS key, record FROM ${table} WHERE channel=$1`, [CHANNEL]);
  const authority = new Map(expected.map((entry) => [entry.key, entry.record]));
  const issues = [];
  for (const row of rows) {
    if (!authority.has(row.key)) issues.push({ table, key: row.key, problem: "unexpected" });
    else if (!isDeepStrictEqual(authority.get(row.key), row.record)) issues.push({ table, key: row.key, problem: "different" });
    authority.delete(row.key);
  }
  for (const missing of authority.keys()) issues.push({ table, key: missing, problem: "missing" });
  return { table, projected: rows.length, fabric: expected.length, issues };
}

export async function reconcile(pool: Pool) {
  const bank = await connectBank(1, "reviewer");
  try {
    return await inTransaction(pool, async (db) => {
      const before = await ledgerHead(bank);
      const cp = await checkpoint(db);
      if (BigInt(cp.next_block) !== before.height) throw new Error("Wait for the projection to catch up before reconciling.");
      if (cp.last_block_hash !== before.hash) throw new Error("Projection checkpoint hash differs from the Fabric tip.");
      const { rows: [blocks] } = await db.query<{ count: string }>(
        "SELECT count(*)::text AS count FROM ledger_blocks WHERE channel=$1 AND block_number < $2",
        [CHANNEL, before.height.toString()]);
      if (BigInt(blocks.count) !== before.height) throw new Error("Projection checkpoint has missing historical blocks.");
      const accounts = z.array(account).parse(await bank.evaluate("ListAccounts"));
      const payments = z.array(payment).parse(await bank.evaluate("ListPayments"));
      const assessments: Item[] = [];
      const reviews: Item[] = [];
      for (const row of payments) {
        const [risk, review] = await Promise.all([
          bank.evaluate("GetRiskAssessments", row.paymentId), bank.evaluate("GetReviewDecisions", row.paymentId),
        ]);
        for (const entry of z.array(riskAssessment).parse(risk)) {
          assessments.push({ key: `${row.paymentId}/${entry.assessorMSP}`, record: entry });
        }
        for (const entry of z.array(reviewDecision).parse(review)) {
          reviews.push({ key: `${row.paymentId}/${entry.reviewerMSP}`, record: entry });
        }
      }
      const after = await ledgerHead(bank);
      if (after.height !== before.height || after.hash !== before.hash) throw new Error("Fabric advanced during reconciliation. Retry against a stable tip.");
      const results = [
        await compare(db, "accounts", "account_id", accounts.map((record) => ({ key: record.accountId, record }))),
        await compare(db, "payments", "payment_id", payments.map((record) => ({ key: record.paymentId, record }))),
        await compare(db, "risk_assessments", "payment_id || '/' || assessor_msp", assessments),
        await compare(db, "review_decisions", "payment_id || '/' || reviewer_msp", reviews),
      ];
      return { matches: results.every(({ issues }) => !issues.length), checkedThroughBlock: (after.height - 1n).toString(), results };
    }, "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
  } finally { bank.close(); }
}
