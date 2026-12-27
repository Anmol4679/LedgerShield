import { readFile } from "node:fs/promises";
import { z } from "zod";
import { CHANNEL, createPool } from "./database.js";
import { connectBank } from "./fabric.js";
import { reportSchema, verifyReport } from "./reports.js";
import { riskAssessment } from "./records.js";

const path = process.argv[2];
const pool = createPool("api");
try {
  if (!path) throw new Error("Provide a report JSON file");
  const report = reportSchema.parse(JSON.parse(await readFile(path, "utf8")));
  const bank = await connectBank(report.assessorMSP === "Org1MSP" ? 1 : 2, "risk-assessor");
  try {
    const records = z.array(riskAssessment).parse(await bank.evaluate("GetRiskAssessments", report.payment.paymentId));
    const assessment = records.find((entry) => entry.assessorMSP === report.assessorMSP);
    if (!assessment || !verifyReport(report, assessment)) {
      throw new Error("Report does not match the authoritative Fabric assessment");
    }
    const check = await pool.query(`SELECT 1 FROM ledger_transactions WHERE channel=$1 AND transaction_id=$2
      AND ($3::bigint,$4::integer) <= (block_number,tx_position)`,
    [CHANNEL, report.payment.creationTransactionId, report.cutoff.blockNumber, report.cutoff.transactionPosition]);
    if (!check.rowCount) throw new Error("The report cutoff must be at or before the indexed payment reservation");
    const stored = await pool.query(`INSERT INTO ledgershield_offchain.assessment_reports
      (channel,payment_id,assessor_msp,assessment_tx,report_hash,format_version,report)
      VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (channel,assessment_tx) DO NOTHING
      RETURNING assessment_tx`,
    [CHANNEL, assessment.paymentId, assessment.assessorMSP, assessment.transactionId, assessment.reportHash,
      report.format, JSON.stringify(report)]);
    if (stored.rowCount) {
      console.log(`Verified and stored report for assessment transaction ${assessment.transactionId}.`);
    } else {
      const { rows: [archived] } = await pool.query<{ report_hash: string; report: unknown }>(
        "SELECT report_hash,report FROM ledgershield_offchain.assessment_reports WHERE channel=$1 AND assessment_tx=$2",
        [CHANNEL, assessment.transactionId]);
      if (archived?.report_hash !== assessment.reportHash || !verifyReport(reportSchema.parse(archived.report), assessment)) {
        throw new Error("Stored report does not match the authoritative Fabric assessment");
      }
      console.log(`Verified the existing report for assessment transaction ${assessment.transactionId}.`);
    }
  } finally { bank.close(); }
} catch {
  console.error("Report was not stored. Check its format, cutoff, matching Fabric assessment and database connectivity.");
  process.exitCode = 1;
} finally { await pool.end(); }
