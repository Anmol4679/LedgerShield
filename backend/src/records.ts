import { z } from "zod";

export const org = z.enum(["Org1MSP", "Org2MSP"]);
export const id = z.string().regex(/^syn-[a-z0-9](?:[a-z0-9-]{0,58}[a-z0-9])?$/);
export const digest = z.string().regex(/^[0-9a-f]{64}$/);
export const identifier = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/);
export const paise = z.string().regex(/^(0|[1-9][0-9]{0,15})$/)
  .pipe(z.string().refine((value) => BigInt(value) <= 1_000_000_000_000_000n));
export const positivePaise = paise.refine((value) => value !== "0");
export const timestamp = z.iso.datetime();
export const state = z.enum(["AWAITING_ASSESSMENTS", "HOLD", "SETTLED", "REJECTED"]);
export const score = z.number().int().min(0).max(10_000);
export const decision = z.enum(["APPROVE", "REJECT"]);
export const reason = z.enum(["VERIFIED_PAYMENT","FALSE_POSITIVE","SUSPECTED_FRAUD","POLICY_VIOLATION"]);
const tx = { transactionId: digest, timestamp };
const creation = { creationTransactionId: digest, createdAt: timestamp };
export const account = z.object({
  accountId: id, ownerMSP: org, bankId: z.enum(["BANK_A","BANK_B"]), currency: z.literal("INR"),
  balancePaise: paise, reservedPaise: paise, schemaVersion: z.literal(1), ...creation,
}).refine((value) => BigInt(value.balancePaise) >= BigInt(value.reservedPaise));
export const payment = z.object({
  paymentId: id, senderAccountId: id, receiverAccountId: id, senderMSP: org, receiverMSP: org,
  amountPaise: positivePaise, currency: z.literal("INR"), status: state, ...creation,
  schemaVersion: z.union([z.literal(1),z.literal(2)]), assessmentPolicyVersion: identifier.optional(),
  settlement: z.object({ ...tx, method: z.enum(["RISK_POLICY","DUAL_BANK_REVIEW"]) }).optional(),
  rejection: z.object({ ...tx, reviewerMSP: org, reasonCode: reason }).optional(),
}).refine((value) => (value.status === "SETTLED") === !!value.settlement &&
                    (value.status === "REJECTED") === !!value.rejection);
export const riskAssessment = z.object({
  paymentId: id, paymentCreationTransactionId: digest, paymentDigest: digest, assessorMSP: org, score,
  modelVersion: identifier, modelDigest: digest, reportHash: digest, assessmentPolicyVersion: identifier, ...tx,
});
export const reviewDecision = z.object({
  paymentId: id, paymentCreationTransactionId: digest, reviewerMSP: org, actorId: digest, decision, reasonCode: reason, ...tx,
});

export type Organization = z.infer<typeof org>;
export type Account = z.infer<typeof account>;
export type Payment = z.infer<typeof payment>;
export type RiskAssessment = z.infer<typeof riskAssessment>;
export type ReviewDecision = z.infer<typeof reviewDecision>;
