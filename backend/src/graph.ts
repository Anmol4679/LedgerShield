import type { Pool } from "pg";
import { z } from "zod";
import { CHANNEL } from "./database.js";
import { id, timestamp } from "./records.js";
import type { Organization } from "./records.js";

export const position = z.strictObject({
  blockNumber: z.string().regex(/^(0|[1-9][0-9]{0,18})$/)
    .pipe(z.string().refine((number) => BigInt(number) <= 9_223_372_036_854_775_807n)),
  transactionPosition: z.number().int().min(0).max(2_147_483_647),
});

const window = z.strictObject({
  before: position, after: position.optional(), from: timestamp, to: timestamp,
  senderAccountId: id.optional(), receiverAccountId: id.optional(),
  limit: z.number().int().min(1).max(1000).default(500),
}).refine((value) => Date.parse(value.from) < Date.parse(value.to));

export interface SettledEdge {
  paymentId: string;
  senderAccountId: string;
  receiverAccountId: string;
  senderMSP: Organization;
  receiverMSP: Organization;
  amountPaise: string;
  settledAt: string;
  blockNumber: string;
  transactionPosition: number;
}

// Internal graph reader. Use a strict ledger cutoff before a candidate payment's reservation.
export async function settledEdges(pool: Pick<Pool, "query">, input: z.input<typeof window>): Promise<SettledEdge[]> {
  const f = window.parse(input);
  const result = await pool.query<SettledEdge>(`SELECT payment_id AS "paymentId",sender_account_id AS "senderAccountId",
    receiver_account_id AS "receiverAccountId",sender_msp AS "senderMSP",receiver_msp AS "receiverMSP",
    amount_paise AS "amountPaise",record->'settlement'->>'timestamp' AS "settledAt",
    settled_block AS "blockNumber",settled_position AS "transactionPosition"
    FROM payments WHERE channel=$1 AND status='SETTLED' AND settled_at >= $2 AND settled_at < $3
      AND (settled_block,settled_position) < ($4::bigint,$5::integer)
      AND ($6::text IS NULL OR sender_account_id=$6) AND ($7::text IS NULL OR receiver_account_id=$7)
      AND ($8::bigint IS NULL OR (settled_block,settled_position) > ($8::bigint,$9::integer))
    ORDER BY settled_block,settled_position LIMIT $10`,
  [CHANNEL, f.from, f.to, f.before.blockNumber, f.before.transactionPosition,
    f.senderAccountId ?? null, f.receiverAccountId ?? null,
    f.after?.blockNumber ?? null, f.after?.transactionPosition ?? null, f.limit]);
  return result.rows;
}
