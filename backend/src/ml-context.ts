import { common } from "@hyperledger/fabric-protos";
import { isDeepStrictEqual } from "node:util";
import type { Pool } from "pg";
import { CHANNEL, inTransaction } from "./database.js";
import { decodeBlock } from "./block-decoder.js";
import type { BankConnection } from "./fabric.js";
import { settledEdges, position } from "./graph.js";
import type { SettledEdge } from "./graph.js";
import { paymentTerms } from "./reports.js";
import type { Payment } from "./records.js";
import type { z } from "zod";

export type PaymentTerms = z.infer<typeof paymentTerms>;
export type Cutoff = z.infer<typeof position>;
export interface InferenceContext { payment: PaymentTerms; reservationPosition: Cutoff; history: SettledEdge[] }
export class MlFailure extends Error {
  constructor(readonly code: string, readonly permanent = false) { super(code); }
}
export function immutableTerms(p: Payment): PaymentTerms {
  const { paymentId, creationTransactionId, createdAt, senderAccountId, receiverAccountId,
    senderMSP, receiverMSP, amountPaise, currency } = p;
  return paymentTerms.parse({ paymentId, creationTransactionId, createdAt, senderAccountId, receiverAccountId,
    senderMSP, receiverMSP, amountPaise, currency });
}
export async function committedReservation(bank: BankConnection, p: PaymentTerms) {
  const bytes = await bank.network.getContract("qscc").evaluateTransaction("GetBlockByTxID", CHANNEL, p.creationTransactionId);
  const block = decodeBlock(common.Block.deserializeBinary(bytes));
  const tx = block.transactions.find(({ id }) => id === p.creationTransactionId);
  const write = tx?.writes.find((item) => item.kind === "payment" && item.id === p.paymentId);
  if (!tx || write?.kind !== "payment" || !isDeepStrictEqual(immutableTerms(write.record), p)
      || !tx.events.some((event) => event.name === "PaymentReserved" && event.id === p.paymentId)) {
    throw new MlFailure("INVALID_RESERVATION", true);
  }
  return { cutoff: { blockNumber: block.number.toString(), transactionPosition: tx.position }, hash: block.hash };
}

export async function historicalContext(pool: Pool, p: PaymentTerms, cutoff: Cutoff, hash: string): Promise<InferenceContext> {
  return inTransaction(pool, async (db) => {
    const { rows: [row] } = await db.query<{ next_block: string; block_hash: string; count: string }>(`
      SELECT next_block,b.block_hash,
        (SELECT count(*) FROM ledger_blocks WHERE channel=$1 AND block_number <= $2) AS count
      FROM indexer_checkpoints c JOIN ledger_blocks b USING(channel)
      JOIN ledger_transactions t USING(channel,block_number)
      WHERE c.channel=$1 AND b.block_number=$2 AND t.tx_position=$3 AND t.transaction_id=$4`,
    [CHANNEL, cutoff.blockNumber, cutoff.transactionPosition, p.creationTransactionId]);
    if (!row || BigInt(row.next_block) <= BigInt(cutoff.blockNumber)
        || BigInt(row.count) !== BigInt(cutoff.blockNumber) + 1n) throw new MlFailure("PROJECTION_INCOMPLETE");
    if (row.block_hash !== hash) throw new MlFailure("PROJECTION_HASH_MISMATCH", true);

    // PostgreSQL timestamps round nanoseconds. Fetch a slightly wider interval, then apply the exact window.
    const t = Date.parse(p.createdAt);
    const low = new Date(t - 86_400_000 - 1).toISOString().slice(0, 19);
    const high = new Date(t + 2).toISOString();
    const lowerExact = new Date(t - 86_400_000).toISOString().slice(0, 19) + p.createdAt.slice(19);
    const history: SettledEdge[] = [];
    let after: Cutoff | undefined;
    for (;;) {
      const rows = await settledEdges(db, { from: low + "Z", to: high, before: cutoff, after, limit: 1000 });
      for (const edge of rows) {
        if (edge.paymentId !== p.paymentId && edge.settledAt >= lowerExact && edge.settledAt <= p.createdAt) {
          history.push(edge);
          if (history.length > 5000) throw new MlFailure("CONTEXT_EXCEEDS_MODEL_LIMIT", true);
        }
      }
      if (rows.length < 1000) break;
      const last = rows[rows.length - 1];
      after = { blockNumber: last.blockNumber, transactionPosition: last.transactionPosition };
    }
    return { payment: p, reservationPosition: cutoff, history };
  }, "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
}
