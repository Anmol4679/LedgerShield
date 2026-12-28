export function distribution(samples) {
  const ordered = samples.filter(Number.isFinite).sort((a, b) => a - b);
  const n = ordered.length;
  if (!n) return { n, medianMs: null, meanMs: null, p95Ms: null };
  return {
    n,
    medianMs: (ordered[Math.floor((n - 1) / 2)] + ordered[Math.floor(n / 2)]) / 2,
    meanMs: ordered.reduce((sum, value) => sum + value, 0) / n,
    p95Ms: ordered[Math.ceil(0.95 * n) - 1],
  };
}

export function summarize(attempts, elapsedMs) {
  const count = (outcome) => attempts.filter((attempt) => attempt.outcome === outcome).length;
  return {
    attempts: attempts.length, valid: count("VALID"), invalid: count("INVALID"),
    mvcc: attempts.filter((attempt) => attempt.code === 11 && attempt.outcome === "INVALID").length,
    rejected: count("REJECTED"), unknown: count("UNKNOWN"), elapsedMs,
    validTps: elapsedMs > 0 ? count("VALID") * 1000 / elapsedMs : null,
    validLatency: distribution(attempts.filter((attempt) => attempt.outcome === "VALID").map((attempt) => attempt.latencyMs)),
    invalidLatency: distribution(attempts.filter((attempt) => attempt.outcome === "INVALID").map((attempt) => attempt.latencyMs)),
    indexDelay: distribution(attempts.filter((attempt) => attempt.outcome === "VALID").map((attempt) => attempt.indexDelayMs)),
  };
}
