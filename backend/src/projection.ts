import type { Pool, PoolClient } from "pg";
import { CHANNEL, inTransaction } from "./database.js";
import { LedgerInvariantError } from "./block-decoder.js";
import type { LedgerBlock, LedgerTransaction, StateWrite } from "./block-decoder.js";

interface Checkpoint {
  next_block: string;
  last_block_hash: string | null;
  processed_at: Date | null;
}

export async function checkpoint(db: Pool | PoolClient): Promise<Checkpoint> {
  const result = await db.query<Checkpoint>("SELECT next_block, last_block_hash, processed_at FROM indexer_checkpoints WHERE channel=$1", [CHANNEL]);
  return result.rows[0] ?? { next_block: "0", last_block_hash: null, processed_at: null };
}

async function saveWrite(db: PoolClient, block: LedgerBlock, tx: LedgerTransaction, write: StateWrite) {
  const record = JSON.stringify(write.record);
  await db.query(`INSERT INTO ledger_state_writes
    (channel,transaction_id,action_position,write_position,record_type,record_id,record)
    VALUES ($1,$2,$3,$4,$5,$6,$7)`, [CHANNEL, tx.id, write.action, write.position, write.kind, write.id, record]);
  switch (write.kind) {
    case "account":
      await db.query(`INSERT INTO accounts (channel,created_at,last_tx,record) VALUES ($1,$2,$3,$4)
        ON CONFLICT (channel,account_id) DO UPDATE SET record=EXCLUDED.record,last_tx=EXCLUDED.last_tx`,
      [CHANNEL, write.record.createdAt, tx.id, record]);
      break;
    case "payment": {
      const settled = write.record.settlement;
      if (settled && settled.transactionId !== tx.id) throw new LedgerInvariantError("Settlement provenance mismatch");
      await db.query(`INSERT INTO payments (channel,created_at,last_tx,settled_at,settled_block,settled_position,record)
        VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (channel,payment_id) DO UPDATE
        SET record=EXCLUDED.record,last_tx=EXCLUDED.last_tx,settled_at=EXCLUDED.settled_at,
          settled_block=EXCLUDED.settled_block,settled_position=EXCLUDED.settled_position`,
      [CHANNEL, write.record.createdAt, tx.id, settled?.timestamp ?? null,
        settled ? block.number.toString() : null, settled ? tx.position : null, record]);
      break;
    }
    case "riskAssessment":
    case "reviewDecision": {
      if (write.record.transactionId !== tx.id) throw new LedgerInvariantError("Decision provenance mismatch");
      const table = write.kind === "riskAssessment" ? "risk_assessments" : "review_decisions";
      await db.query(`INSERT INTO ${table} (channel,recorded_at,record) VALUES ($1,$2,$3)`,
        [CHANNEL, write.record.timestamp, record]);
      break;
    }
  }
}

async function saveTransaction(db: PoolClient, block: LedgerBlock, tx: LedgerTransaction) {
  await db.query(`INSERT INTO ledger_transactions (channel,transaction_id,block_number,tx_position,ledger_timestamp,ledger_time)
    VALUES ($1,$2,$3,$4,$5,$6)`, [CHANNEL, tx.id, block.number.toString(), tx.position, tx.timestamp, tx.timestamp]);
  for (const write of tx.writes) await saveWrite(db, block, tx, write);
  for (const event of tx.events) {
    await db.query(`INSERT INTO ledger_events (channel,transaction_id,event_position,event_name,record_id,payload)
      VALUES ($1,$2,$3,$4,$5,$6)`, [CHANNEL, tx.id, event.position, event.name, event.id, JSON.stringify(event.payload)]);
    if (event.name === "PaymentHeld") {
      await db.query(`INSERT INTO fraud_alerts (channel,payment_id,hold_transaction_id,hold_block,risk_scores,status,opened_at)
        SELECT $1,$2,$3,$4,COALESCE(jsonb_object_agg(assessor_msp,score),'{}'::jsonb),'HOLD',$5
        FROM risk_assessments WHERE channel=$1 AND payment_id=$2`,
      [CHANNEL, event.id, tx.id, block.number.toString(), tx.timestamp]);
    } else if (event.name === "PaymentSettled" || event.name === "PaymentRejected") {
      await db.query(`UPDATE fraud_alerts SET status=$3,resolution_transaction_id=$4
        WHERE channel=$1 AND payment_id=$2 AND status='HOLD'`,
      [CHANNEL, event.id, event.name === "PaymentSettled" ? "SETTLED" : "REJECTED", tx.id]);
    }
  }
}

export async function projectBlock(pool: Pool, block: LedgerBlock): Promise<"indexed" | "duplicate"> {
  return inTransaction(pool, async (db) => {
    await db.query("INSERT INTO indexer_checkpoints (channel,next_block) VALUES ($1,0) ON CONFLICT DO NOTHING", [CHANNEL]);
    const { rows: [cp] } = await db.query<Checkpoint>(
      "SELECT next_block,last_block_hash,processed_at FROM indexer_checkpoints WHERE channel=$1 FOR UPDATE", [CHANNEL]);
    const next = BigInt(cp.next_block);
    const { rows: [tip] } = await db.query<{ block_number: string; block_hash: string }>(
      "SELECT block_number,block_hash FROM ledger_blocks WHERE channel=$1 ORDER BY block_number DESC LIMIT 1", [CHANNEL]);
    if ((tip ? BigInt(tip.block_number) + 1n !== next || tip.block_hash !== cp.last_block_hash
      : next !== 0n || cp.last_block_hash !== null)) {
      throw new LedgerInvariantError("Checkpoint does not match the projected block tip");
    }
    if (block.number < next) {
      const previous = await db.query<{ block_hash: string }>("SELECT block_hash FROM ledger_blocks WHERE channel=$1 AND block_number=$2",
        [CHANNEL, block.number.toString()]);
      if (previous.rows[0]?.block_hash !== block.hash) throw new LedgerInvariantError("Replay block does not match projected history");
      return "duplicate";
    }
    if (block.number !== next) throw new LedgerInvariantError("Missing block before checkpoint advance");
    if (block.previousHash !== (cp.last_block_hash ?? "")) throw new LedgerInvariantError("Incoming block has an unexpected parent");
    await db.query("INSERT INTO ledger_blocks VALUES ($1,$2,$3,$4,$5)",
      [CHANNEL, block.number.toString(), block.hash, block.dataHash, block.previousHash]);
    for (const tx of block.transactions) await saveTransaction(db, block, tx);
    await db.query("UPDATE indexer_checkpoints SET next_block=$2,last_block_hash=$3,processed_at=now() WHERE channel=$1",
      [CHANNEL, (next + 1n).toString(), block.hash]);
    return "indexed";
  });
}
