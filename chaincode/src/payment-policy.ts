import { createHash } from "node:crypto";
import { availableBalance, MAX_PAISE, parsePaise } from "./model";
import type { Account, BankMSP, Payment, ReviewDecision } from "./model";

export const POLICY_VERSION = "mvp-risk-v1";
export const HOLD_THRESHOLD = 6_000;

function digest(fields: string[]): string {
  return createHash("sha256").update(JSON.stringify(fields), "utf8").digest("hex");
}

export function paymentDigest(payment: Payment): string {
  return digest([
    "ledgershield.payment.v1", payment.paymentId, payment.creationTransactionId, payment.createdAt,
    payment.senderAccountId, payment.receiverAccountId, payment.senderMSP, payment.receiverMSP,
    payment.amountPaise, payment.currency,
  ]);
}

export function reviewerActorId(msp: BankMSP, identity: string): string {
  return digest(["ledgershield.reviewer.v1", msp, identity]);
}

export function assessmentPolicy(payment: Payment): string {
  if (payment.assessmentPolicyVersion === POLICY_VERSION ||
      (payment.schemaVersion === 1 && payment.assessmentPolicyVersion === undefined)) {
    return POLICY_VERSION;
  }
  throw new Error("UNSUPPORTED_POLICY: payment has no supported assessment policy");
}

export function parseScore(value: string): number {
  if (typeof value !== "string" || !/^(?:0|[1-9][0-9]{0,4})(?![\s\S])/.test(value) || Number(value) > 10_000) {
    throw new Error("INVALID_SCORE: score must be a canonical integer from 0 to 10000");
  }
  return Number(value);
}

export function validateEvidence(modelVersion: string, modelDigest: string, reportHash: string): void {
  if (typeof modelVersion !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}(?![\s\S])/.test(modelVersion)) {
    throw new Error("INVALID_MODEL_VERSION: use 1–64 identifier characters");
  }
  for (const value of [modelDigest, reportHash]) {
    if (typeof value !== "string" || !/^[0-9a-f]{64}(?![\s\S])/.test(value)) {
      throw new Error("INVALID_HASH: expected lowercase SHA-256 hexadecimal");
    }
  }
}

export function reviewDecision(decision: string, reasonCode: string): ReviewDecision["decision"] {
  if (decision !== "APPROVE" && decision !== "REJECT") {
    throw new Error("INVALID_DECISION: use APPROVE or REJECT");
  }
  const allowed = decision === "APPROVE" ? ["VERIFIED_PAYMENT", "FALSE_POSITIVE"] : ["SUSPECTED_FRAUD", "POLICY_VIOLATION"];
  if (!allowed.includes(reasonCode)) {
    throw new Error("INVALID_REASON: reason code does not match the decision");
  }
  return decision;
}

export function releaseReservation(sender: Account, amount: bigint): Account {
  availableBalance(sender);
  const reserved = BigInt(sender.reservedPaise);
  if (amount <= 0n || reserved < amount) {
    throw new Error("INVALID_RESERVATION: sender does not have the reserved amount");
  }
  return { ...sender, reservedPaise: (reserved - amount).toString() };
}

export function settleBalances(sender: Account, receiver: Account, amountPaise: string): [Account, Account] {
  const amount = parsePaise(amountPaise, "amountPaise", false);
  const released = releaseReservation(sender, amount);
  availableBalance(receiver);
  const credited = BigInt(receiver.balancePaise) + amount;
  if (credited > MAX_PAISE) {
    throw new Error("BALANCE_LIMIT: receiver balance would exceed the paise limit");
  }
  return [
    { ...released, balancePaise: (BigInt(sender.balancePaise) - amount).toString() },
    { ...receiver, balancePaise: credited.toString() },
  ];
}
