import { createHash } from "node:crypto";
import { z } from "zod";
import { position } from "./graph.js";
import { digest, id, identifier, org, positivePaise, score, timestamp } from "./records.js";
import type { RiskAssessment } from "./records.js";

export const paymentTerms = z.strictObject({
  paymentId: id, creationTransactionId: digest,
  createdAt: timestamp.and(z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{9}Z$/)),
  senderAccountId: id, receiverAccountId: id, senderMSP: org, receiverMSP: org,
  amountPaise: positivePaise, currency: z.literal("INR"),
});
export const reportSchema = z.strictObject({
  format: z.literal("ledgershield-report-v1"), payment: paymentTerms, assessorMSP: org, score,
  modelVersion: identifier, modelDigest: digest, featureSchemaVersion: identifier, cutoff: position,
  explanation: z.strictObject({
    method: identifier,
    features: z.array(z.strictObject({
      name: identifier, contributionMicros: z.number().int().min(-1_000_000_000).max(1_000_000_000),
    })).max(100),
  }),
}).refine((value) => new Set(value.explanation.features.map(({ name }) => name)).size === value.explanation.features.length);

export type AssessmentReport = z.infer<typeof reportSchema>;

const hash = (value: string) => createHash("sha256").update(value, "utf8").digest("hex");
function terms(p: AssessmentReport["payment"]) {
  return [p.paymentId, p.creationTransactionId, p.createdAt, p.senderAccountId, p.receiverAccountId,
    p.senderMSP, p.receiverMSP, p.amountPaise, p.currency];
}

export function serializeReport(input: unknown): string {
  const report = reportSchema.parse(input);
  const features = [...report.explanation.features]
    .sort((a, b) => a.name === b.name ? 0 : a.name < b.name ? -1 : 1)
    .map(({ name, contributionMicros }) => [name, contributionMicros]);
  return JSON.stringify([report.format, terms(report.payment), report.assessorMSP, report.score,
    report.modelVersion, report.modelDigest, report.featureSchemaVersion,
    [report.cutoff.blockNumber, report.cutoff.transactionPosition], [report.explanation.method, features]]);
}

export function reportDigest(input: unknown): string {
  return hash(serializeReport(input));
}

export function verifyReport(report: AssessmentReport, assessment: RiskAssessment): boolean {
  return assessment.reportHash === reportDigest(report) &&
    assessment.paymentId === report.payment.paymentId &&
    assessment.paymentCreationTransactionId === report.payment.creationTransactionId &&
    assessment.paymentDigest === hash(JSON.stringify(["ledgershield.payment.v1", ...terms(report.payment)])) &&
    assessment.assessorMSP === report.assessorMSP && assessment.score === report.score &&
    assessment.modelVersion === report.modelVersion && assessment.modelDigest === report.modelDigest;
}
