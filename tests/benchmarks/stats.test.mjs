import { test } from "node:test";
import assert from "node:assert/strict";
import { distribution, summarize } from "../../scripts/benchmarks/stats.mjs";

test("latency statistics keep empty groups missing and use nearest-rank p95", () => {
  assert.deepEqual(distribution([]), { n: 0, medianMs: null, meanMs: null, p95Ms: null });
  assert.deepEqual(distribution([4, 1, 10, 2, undefined]), { n: 4, medianMs: 3, meanMs: 4.25, p95Ms: 10 });
  assert.equal(distribution(Array.from({ length: 20 }, (_, i) => i + 1)).p95Ms, 19);
});

test("throughput counts valid statuses and MVCC is a subset of invalid commits", () => {
  const data = summarize([{outcome:"VALID",latencyMs:5,indexDelayMs:1},{outcome:"INVALID",code:11,latencyMs:6},
    {outcome:"INVALID",code:10},{outcome:"REJECTED"},{outcome:"UNKNOWN"}], 250);
  assert.deepEqual([data.valid,data.invalid,data.mvcc,data.rejected,data.unknown,data.validTps],[1,2,1,1,1,4]);
  assert.equal(data.indexDelay.n, 1);
});
