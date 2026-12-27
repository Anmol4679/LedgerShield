import { createHash } from "node:crypto";
import { common, peer, ledger } from "@hyperledger/fabric-protos";
import { blockNumber } from "./fabric.js";
import { CHANNEL } from "./database.js";
import { account, digest, payment, riskAssessment, reviewDecision } from "./records.js";
import type { Account, Payment, RiskAssessment, ReviewDecision } from "./records.js";

type RecordWrite =
  | { kind: "account"; record: Account }
  | { kind: "payment"; record: Payment }
  | { kind: "riskAssessment"; record: RiskAssessment }
  | { kind: "reviewDecision"; record: ReviewDecision };
export type StateWrite = RecordWrite & { id: string; action: number; position: number };
export type LedgerEvent = { name: string; id: string; position: number; payload: object };
export interface LedgerTransaction {
  id: string;
  position: number;
  timestamp: string;
  writes: StateWrite[];
  events: LedgerEvent[];
}
export interface LedgerBlock {
  number: bigint;
  hash: string;
  previousHash: string;
  dataHash: string;
  transactions: LedgerTransaction[];
}
export class LedgerInvariantError extends Error {}

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

function der(tag: number, value: Buffer): Buffer {
  if (value.length >= 128) throw new LedgerInvariantError("Unsupported header length");
  return Buffer.concat([Buffer.from([tag, value.length]), value]);
}

function headerHash(number: bigint, previous: Buffer, data: Buffer): string {
  let hex = number.toString(16);
  if (hex.length % 2) hex = "0" + hex;
  const unsigned = Buffer.from(hex, "hex");
  const integer = unsigned[0] & 128 ? Buffer.concat([Buffer.from([0]), unsigned]) : unsigned;
  return sha256(der(0x30, Buffer.concat([der(0x02, integer), der(0x04, previous), der(0x04, data)])));
}

function decodeWrite(key: string, data: Uint8Array): RecordWrite & { id: string } {
  const [start, type, id, msp, end, ...rest] = key.split("\0");
  if (start !== "" || rest.length) throw new LedgerInvariantError("Invalid composite key");
  const value: unknown = JSON.parse(Buffer.from(data).toString("utf8"));
  if (type === "account" && msp === "" && end === undefined) {
    const record = account.parse(value);
    if (record.accountId === id) return { kind: "account", id, record };
  } else if (type === "payment" && msp === "" && end === undefined) {
    const record = payment.parse(value);
    if (record.paymentId === id) return { kind: "payment", id, record };
  } else if (type === "riskAssessment" && end === "") {
    const record = riskAssessment.parse(value);
    if (record.paymentId === id && record.assessorMSP === msp) return { kind: "riskAssessment", id, record };
  } else if (type === "reviewDecision" && end === "") {
    const record = reviewDecision.parse(value);
    if (record.paymentId === id && record.reviewerMSP === msp) return { kind: "reviewDecision", id, record };
  }
  throw new LedgerInvariantError("Unknown or mismatched LedgerShield composite key");
}

const eventStates = new Map([
  ["PaymentReserved", "AWAITING_ASSESSMENTS"], ["RiskAssessmentRecorded", "AWAITING_ASSESSMENTS"],
  ["PaymentHeld", "HOLD"], ["ReviewRecorded", "HOLD"],
  ["PaymentSettled", "SETTLED"], ["PaymentRejected", "REJECTED"],
]);

function decodeEvent(action: peer.ChaincodeAction, position: number, tx: LedgerTransaction, writes: StateWrite[]): LedgerEvent {
  const event = peer.ChaincodeEvent.deserializeBinary(action.getEvents_asU8());
  if (event.getChaincodeId() !== CHANNEL || event.getTxId() !== tx.id) {
    throw new LedgerInvariantError("Event provenance mismatch");
  }
  const name = event.getEventName();
  const raw = JSON.parse(Buffer.from(event.getPayload_asU8()).toString("utf8"));
  if (name === "SyntheticAccountOpened") {
    const opened = writes.find((write) => write.kind === "account" && write.id === raw.accountId);
    if (opened?.kind === "account") {
      return { name, id: opened.id, position, payload: { ...opened.record, openingBalancePaise: opened.record.balancePaise } };
    }
  } else {
    const updated = writes.find((write) => write.kind === "payment" && write.id === raw.paymentId);
    if (updated?.kind === "payment" && updated.record.status === eventStates.get(name) && raw.status === updated.record.status) {
      const assessment = writes.find((write) => write.kind === "riskAssessment");
      const review = writes.find((write) => write.kind === "reviewDecision");
      return { name, id: updated.id, position, payload: {
        ...updated.record, transactionId: tx.id, timestamp: tx.timestamp,
        ...(assessment && { assessment: assessment.record }), ...(review && { review: review.record }),
      } };
    }
  }
  throw new LedgerInvariantError("Event does not match its LedgerShield state writes");
}

function projectTransaction(raw: Uint8Array, position: number): LedgerTransaction | undefined {
  const envelope = common.Envelope.deserializeBinary(raw);
  const payload = common.Payload.deserializeBinary(envelope.getPayload_asU8());
  const header = payload.getHeader();
  if (!header) throw new LedgerInvariantError("Transaction header is missing");
  const channel = common.ChannelHeader.deserializeBinary(header.getChannelHeader_asU8());
  if (channel.getChannelId() !== CHANNEL) throw new LedgerInvariantError("Unexpected channel");
  if (channel.getType() !== common.HeaderType.ENDORSER_TRANSACTION) return;

  const timestamp = channel.getTimestamp();
  if (!timestamp) throw new LedgerInvariantError("Missing signed transaction timestamp");
  const utc = new Date(timestamp.getSeconds() * 1_000).toISOString().slice(0, -5);
  const tx: LedgerTransaction = { id: digest.parse(channel.getTxId()), position,
    timestamp: `${utc}.${String(timestamp.getNanos()).padStart(9, "0")}Z`, writes: [], events: [] };

  const actions = peer.Transaction.deserializeBinary(payload.getData_asU8()).getActionsList();
  for (const [actionPosition, entry] of actions.entries()) {
    const endorsed = peer.ChaincodeActionPayload.deserializeBinary(entry.getPayload_asU8()).getAction();
    if (!endorsed) throw new LedgerInvariantError("Endorsed action is missing");
    const response = peer.ProposalResponsePayload.deserializeBinary(endorsed.getProposalResponsePayload_asU8());
    const action = peer.ChaincodeAction.deserializeBinary(response.getExtension_asU8());
    const sets = ledger.rwset.TxReadWriteSet.deserializeBinary(action.getResults_asU8()).getNsRwsetList();
    const writes: StateWrite[] = [];
    for (const set of sets.filter((state) => state.getNamespace() === CHANNEL)) {
      const kv = ledger.rwset.kvrwset.KVRWSet.deserializeBinary(set.getRwset_asU8());
      for (const write of kv.getWritesList()) {
        if (write.getIsDelete()) throw new LedgerInvariantError("Unsupported LedgerShield deletion");
        const decoded = decodeWrite(write.getKey(), write.getValue_asU8());
        writes.push({ ...decoded, action: actionPosition, position: writes.length });
      }
    }
    if (writes.length) {
      tx.writes.push(...writes);
      if (action.getEvents_asU8().length) tx.events.push(decodeEvent(action, actionPosition, tx, writes));
    }
  }
  return tx.writes.length ? tx : undefined;
}

export function decodeBlock(block: common.Block): LedgerBlock {
  try {
    const header = block.getHeader();
    const data = block.getData();
    const metadata = block.getMetadata();
    if (!header || !data || !metadata) throw new LedgerInvariantError("Block header, data or metadata missing");
    const number = blockNumber(header.getNumber());
    const previous = Buffer.from(header.getPreviousHash_asU8());
    const dataHash = Buffer.from(header.getDataHash_asU8());
    const envelopes = data.getDataList_asU8();
    const validators = metadata.getMetadataList_asU8()[common.BlockMetadataIndex.TRANSACTIONS_FILTER];
    if (!validators || validators.length !== envelopes.length) {
      throw new LedgerInvariantError("Block validation metadata does not match its transactions");
    }
    const computed = createHash("sha256");
    for (const envelope of envelopes) computed.update(envelope);
    if (!computed.digest().equals(dataHash) || previous.length !== (number === 0n ? 0 : 32)) {
      throw new LedgerInvariantError("Block data or parent hash is malformed");
    }
    const transactions: LedgerTransaction[] = [];
    for (const [position, raw] of envelopes.entries()) {
      if (validators[position] !== peer.TxValidationCode.VALID) continue;
      const result = projectTransaction(raw, position);
      if (result) transactions.push(result);
    }
    return { number, previousHash: previous.toString("hex"), dataHash: dataHash.toString("hex"),
      hash: headerHash(number, previous, dataHash), transactions };
  } catch (error) {
    if (error instanceof LedgerInvariantError) throw error;
    throw new LedgerInvariantError("Block contains unsupported or malformed ledger data");
  }
}
