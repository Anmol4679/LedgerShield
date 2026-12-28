import { readFile, stat } from "node:fs/promises";
import type { Router } from "express";
import { z } from "zod";
import { HttpError } from "./http-auth.js";
import { digest } from "./records.js";

const directory = new URL("../../docs/research/phase6/artifacts/", import.meta.url);
const mlCharts = ["phase6-model-comparison", "phase6-ablation", "phase6-precision-recall", "phase6-threshold-sensitivity"] as const;
const ledgerCharts = ["phase6-throughput", "phase6-ledger-latency", "phase6-contention", "phase6-ml-latency"] as const;
const chartNames = z.enum([...mlCharts, ...ledgerCharts]);
const kind = z.enum(["ml", "ledger"]);
const count = z.number().int().nonnegative();
const fraction = z.number().min(0).max(1);
const latency = z.object({ n: count, medianMs: z.number().nonnegative().nullable(), meanMs: z.number().nonnegative().nullable(),
  p95Ms: z.number().nonnegative().nullable() });
const classification = z.object({ accuracy: fraction, precision: fraction, recall: fraction, f1: fraction,
  averagePrecision: fraction, rocAuc: fraction, confusionMatrix: z.array(z.array(count).length(2)).length(2),
  flagged: count, falsePositives: count, falseNegatives: count });
const ml = z.object({ schemaVersion: z.literal(1), operationalThreshold: count,
  datasetConfig: z.object({ test_seed: count }), panels: z.object({ test: z.object({ rows: count, suspicious: count }) }),
  models: z.record(z.string(), z.object({ label: z.string(), test: classification })),
  pairedTestApDelta: z.object({ observedDelta: z.number(), lower95: z.number(), upper95: z.number() }),
});
const run = z.object({ valid: count, invalid: count, mvcc: count, unknown: count, rejected: count, validTps: z.number().nonnegative(),
  validLatency: latency, indexDelay: latency });
const ledger = z.object({ schemaVersion: z.literal(1), complete: z.literal(true), completedAt: z.iso.datetime(),
  model: z.object({ modelVersion: z.string(), modelDigest: digest }),
  synthetic: z.array(z.object({ concurrency: count, combined: run, stages: z.object({reservation: run, attestation: run, settlement: run}) })),
  contention: z.array(z.object({ concurrency: count, waves: count, valid: count, invalid: count, mvcc: count, unknown: count,
    rejected: count })),
  ml: z.array(z.object({ concurrency: count, attemptedPayments: count, verifiedPayments: count, lifecycle: latency,
    verificationHttp: latency, inferenceHttpMs: latency, predictionMs: latency, featureMs: latency })),
});

async function artifact(name: string, limit: number) {
  const file = new URL(name, directory);
  if ((await stat(file)).size > limit) throw new Error("Research artifact exceeds its size limit");
  return readFile(file);
}

export function attachResearch(api: Router) {
  api.get("/research/phase6/charts/:name", async (req, res) => {
    const name = chartNames.parse(req.params.name);
    try {
      const bytes = await artifact(name + ".svg", 2_000_000);
      res.set("Content-Security-Policy", "sandbox; default-src 'none'; style-src 'unsafe-inline'");
      res.type("image/svg+xml").send(bytes);
    } catch {
      throw new HttpError(404, "RESEARCH_CHART_UNAVAILABLE", "The requested Phase 6 chart is unavailable.");
    }
  });
  api.get("/research/phase6/:kind", async (req, res) => {
    const selected = kind.parse(req.params.kind);
    try {
      const bytes = await artifact(selected + ".json", 512_000);
      const data = (selected === "ml" ? ml : ledger).parse(JSON.parse(bytes.toString("utf8")));
      const names = selected === "ml" ? mlCharts : ledgerCharts;
      const available = await Promise.all(names.map(async (name) => {
        try { return (await stat(new URL(name + ".svg", directory))).size <= 2_000_000 ? name : null; }
        catch { return null; }
      }));
      res.json({ ...data, charts: available.filter(Boolean) });
    } catch {
      throw new HttpError(404, "RESEARCH_RUN_UNAVAILABLE", "The completed Phase 6 artifact is unavailable.");
    }
  });
}
