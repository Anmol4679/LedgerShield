import assert from "node:assert/strict";
import { test } from "node:test";
import { indicatorCommitment, prepareResponse, preparedIntegrity } from "../../backend/dist/ml-inference.js";
import { reportDigest } from "../../backend/dist/reports.js";

const pin = {modelVersion:"synthetic-unit-fixture",modelDigest:"a".repeat(64),featureSchemaVersion:"temporal-graph-v1"};
const context = {payment:{paymentId:"syn-ml-unit",creationTransactionId:"b".repeat(64),
  createdAt:"2026-01-01T12:00:00.000000000Z",senderAccountId:"syn-a",receiverAccountId:"syn-b",
  senderMSP:"Org1MSP",receiverMSP:"Org2MSP",amountPaise:"100",currency:"INR"},
reservationPosition:{blockNumber:"210",transactionPosition:3},history:[]};

function response(bank="Org1MSP") {
  // Deliberately artificial score used solely to test response validation.
  const report = {format:"ledgershield-report-v1",payment:context.payment,cutoff:context.reservationPosition,
    assessorMSP:bank,score:7000,...pin,explanation:{method:"observed-context-v1",features:[]}};
  return {...pin,riskScore:report.score,assessmentReport:report,reportHash:reportDigest(report),
    ledgerCutoff:report.cutoff,observedIndicators:["Synthetic test observation."],features:{amount_paise:100},
    timings:{featureExtractionMs:1,predictionMs:2}};
}

test("canonical prepared report independently binds the bank, input context, and observed indicators", () => {
  const a=prepareResponse(response(),context,"Org1MSP",pin);
  const b=prepareResponse(response("Org2MSP"),context,"Org2MSP",pin);
  assert.equal(a.contextDigest,b.contextDigest);
  assert.notEqual(a.reportHash,b.reportHash);
  assert.equal(a.report.score,b.report.score);
  assert.ok(preparedIntegrity(a));
  assert.ok(preparedIntegrity(b));
  assert.ok(!preparedIntegrity({...a,featureValues:{amount_paise:101}}));
  assert.ok(!preparedIntegrity({...a,observedIndicators:["Changed observation"]}));
  assert.ok(!preparedIntegrity({...a,contextDigest:"e".repeat(64)}));
  assert.ok(!preparedIntegrity({...a,report:{...a.report,score:1}}));
  assert.equal(a.report.explanation.method,indicatorCommitment(a.contextDigest,a.observedIndicators,a.featureValues));
});

test("mismatched model, invalid score, bank impersonation and unexpected cutoff fail closed", () => {
  assert.throws(()=>prepareResponse({...response(),modelDigest:"c".repeat(64)},context,"Org1MSP",pin),/MODEL_PIN_MISMATCH/);
  assert.throws(()=>prepareResponse({...response(),riskScore:7000.5},context,"Org1MSP",pin),/INVALID_INFERENCE_RESPONSE/);
  assert.throws(()=>prepareResponse(response("Org2MSP"),context,"Org1MSP",pin),/REPORT_BINDING_MISMATCH/);
  assert.throws(()=>prepareResponse({...response(),ledgerCutoff:{blockNumber:"210",transactionPosition:4}},
    context,"Org1MSP",pin),/REPORT_BINDING_MISMATCH/);
  assert.throws(()=>prepareResponse({...response(),reportHash:"d".repeat(64)},context,"Org1MSP",pin),/REPORT_BINDING_MISMATCH/);
});

test("even a correctly hashed response for different payment terms is rejected", () => {
  const different=response();
  different.assessmentReport={...different.assessmentReport,payment:{...context.payment,amountPaise:"101"}};
  different.reportHash=reportDigest(different.assessmentReport);
  assert.throws(()=>prepareResponse(different,context,"Org1MSP",pin),/REPORT_BINDING_MISMATCH/);
});
