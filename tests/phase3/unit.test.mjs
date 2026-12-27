import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { reportDigest, serializeReport, verifyReport } from "../../backend/dist/reports.js";
import { paise, positivePaise } from "../../backend/dist/records.js";
import { projectionSchema } from "../../backend/dist/database.js";
import { blockNumber } from "../../backend/dist/fabric.js";

const vectors = JSON.parse(await readFile(new URL("../fixtures/report-vectors.json", import.meta.url), "utf8"));
test("shared v1 report vectors retain precise block positions and produce identical canonical hashes", () => {
  for (const { report, canonical, sha256 } of vectors) {
    assert.equal(serializeReport(report), canonical);
    assert.equal(reportDigest(report), sha256);
  }
  assert.notEqual(vectors[0].sha256, vectors[1].sha256);
  const report = structuredClone(vectors[0].report);
  report.explanation.features.reverse();
  assert.equal(reportDigest(report), vectors[0].sha256);
});

test("changing report content or signed metadata fails integrity verification", () => {
  const { report, sha256, canonical } = vectors[0];
  const terms = JSON.parse(canonical)[1];
  const paymentDigest = createHash("sha256").update(JSON.stringify(["ledgershield.payment.v1", ...terms])).digest("hex");
  const assessment = { reportHash: sha256, paymentDigest, paymentId: report.payment.paymentId,
    paymentCreationTransactionId: report.payment.creationTransactionId,
    assessorMSP: report.assessorMSP, score: report.score, modelVersion: report.modelVersion, modelDigest: report.modelDigest };
  assert.equal(verifyReport(report, assessment), true);
  assert.equal(verifyReport(vectors[1].report, assessment), false);
  assert.equal(verifyReport(report, { ...assessment, assessorMSP: "Org2MSP" }), false);
});

test("paise validation rejects invalid and imprecise representations", () => {
  assert.equal(paise.parse("1000000000000000"), "1000000000000000");
  for (const amount of [100, "", "abc", "1.1", "01", "-1", "1\n", "1000000000000001"]) {
    assert.equal(paise.safeParse(amount).success, false);
  }
  assert.equal(positivePaise.safeParse("0").success, false);
});

test("projection schema names and SDK block ranges fail closed", () => {
  assert.equal(projectionSchema("ledgershield_projection_test_1"), "ledgershield_projection_test_1");
  assert.throws(() => projectionSchema("public; DROP SCHEMA public"), /Invalid/);
  assert.equal(blockNumber(Number.MAX_SAFE_INTEGER).toString(), "9007199254740991");
  assert.throws(() => blockNumber(Number.MAX_SAFE_INTEGER + 1), /exact/);
});
