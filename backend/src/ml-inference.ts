import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { position } from "./graph.js";
import { MlFailure } from "./ml-context.js";
import type { InferenceContext } from "./ml-context.js";
import { digest, identifier, score } from "./records.js";
import type { Organization } from "./records.js";
import { reportDigest, reportSchema, serializeReport } from "./reports.js";
import type { AssessmentReport } from "./reports.js";

const resultSchema = z.strictObject({
  riskScore: score, modelVersion: identifier, modelDigest: digest, featureSchemaVersion: identifier,
  ledgerCutoff: position, features: z.record(identifier, z.number()),
  observedIndicators: z.array(z.string().min(1).max(250)).min(1).max(12),
  assessmentReport: reportSchema, reportHash: digest,
  timings: z.strictObject({ featureExtractionMs: z.number().nonnegative(), predictionMs: z.number().nonnegative() }),
});

export interface ModelPin { modelVersion: string; modelDigest: string; featureSchemaVersion: string }
export interface PreparedReport {
  report: AssessmentReport; canonical: string; reportHash: string; contextDigest: string; observedIndicators: string[];
  featureValues?: Record<string, number> | null;
  contextMs: number; inferenceMs: number; featureMs: number; predictionMs: number;
}

function sha(value: string) { return createHash("sha256").update(value).digest("hex"); }

export function indicatorCommitment(contextDigest: string, indicators: string[], features?: Record<string, number> | null): string {
  // Older reports bind context and observations only. New reports also bind the ordered feature vector.
  const entries = features ? Object.entries(features).sort(([a],[b]) => a < b ? -1 : a > b ? 1 : 0) : undefined;
  const metadata = entries ? [contextDigest, indicators, entries] : [contextDigest, indicators];
  return (entries ? "ctx-observed-v2-" : "ctx-observed-v1-")
    + createHash("sha256").update(JSON.stringify(metadata)).digest("base64url");
}

export function prepareResponse(raw: unknown, context: InferenceContext, bank: Organization, pin: ModelPin) {
  const parsed = resultSchema.safeParse(raw);
  if (!parsed.success) throw new MlFailure("INVALID_INFERENCE_RESPONSE", true);
  const result = parsed.data;
  const report = result.assessmentReport;
  if (result.modelDigest !== pin.modelDigest || result.modelVersion !== pin.modelVersion
      || result.featureSchemaVersion !== pin.featureSchemaVersion || report.modelDigest !== pin.modelDigest
      || report.modelVersion !== pin.modelVersion || report.featureSchemaVersion !== pin.featureSchemaVersion) {
    throw new MlFailure("MODEL_PIN_MISMATCH", true);
  }
  if (report.assessorMSP !== bank || !isDeepStrictEqual(context.payment, report.payment)
      || !isDeepStrictEqual(report.cutoff, context.reservationPosition)
      || !isDeepStrictEqual(result.ledgerCutoff, context.reservationPosition)
      || report.score !== result.riskScore || result.reportHash !== reportDigest(report)
      || report.explanation.method !== "observed-context-v1" || report.explanation.features.length !== 0) {
    throw new MlFailure("REPORT_BINDING_MISMATCH", true);
  }
  const contextDigest = sha(JSON.stringify(context));
  const observedIndicators = result.observedIndicators;
  const boundReport = { ...report, explanation: { method: indicatorCommitment(contextDigest, observedIndicators, result.features), features: [] } };
  return { report: boundReport, canonical: serializeReport(boundReport), reportHash: reportDigest(boundReport),
    contextDigest, observedIndicators, featureValues: result.features, featureMs: result.timings.featureExtractionMs, predictionMs: result.timings.predictionMs };
}

export function inferenceClient(env = process.env) {
  const origin = env.LS_ML_ORIGIN ?? "http://127.0.0.1:8000";
  if (!/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}$/.test(origin)) throw new Error("ML origin must be loopback");
  const pin = {
    modelDigest: digest.parse(env.LS_ML_TRUSTED_MODEL_SHA256),
    modelVersion: identifier.parse(env.LS_ML_MODEL_VERSION),
    featureSchemaVersion: "temporal-graph-v1",
  };
  const tokens = { Org1MSP: digest.parse(env.LS_ML_TOKEN_ORG1), Org2MSP: digest.parse(env.LS_ML_TOKEN_ORG2) };
  if (tokens.Org1MSP === tokens.Org2MSP) throw new Error("Bank inference credentials must differ");
  return async (context: InferenceContext, bank: Organization) => {
    const started = performance.now();
    let response: Response;
    try {
      response = await fetch(origin + "/v1/assessments", { method: "POST", redirect: "error", signal: AbortSignal.timeout(8000),
        headers: { Authorization: "Bearer " + tokens[bank], "Content-Type": "application/json" },
        body: JSON.stringify(context) });
    } catch { throw new MlFailure("ML_UNAVAILABLE"); }
    if (!response.ok) throw new MlFailure(response.status >= 500 ? "ML_UNAVAILABLE" : "ML_REQUEST_REFUSED", response.status < 500);
    let raw: unknown;
    try { raw = await response.json(); } catch { throw new MlFailure("INVALID_INFERENCE_RESPONSE", true); }
    return { ...prepareResponse(raw, context, bank, pin), inferenceMs: performance.now() - started };
  };
}

export function preparedIntegrity(value: Pick<PreparedReport, "report"|"canonical"|"reportHash"|"contextDigest"|"observedIndicators"|"featureValues">) {
  return value.canonical === serializeReport(value.report) && value.reportHash === reportDigest(value.report)
    && value.report.explanation.method === indicatorCommitment(value.contextDigest, value.observedIndicators, value.featureValues);
}
