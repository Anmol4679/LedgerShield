import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { once } from "node:events";
import { apiClient, until } from "./phase3-client.mjs";
import { createPool } from "../backend/dist/database.js";
import { connectBank } from "../backend/dist/fabric.js";
import { settledEdges } from "../backend/dist/graph.js";
import { inferenceClient, preparedIntegrity } from "../backend/dist/ml-inference.js";
import { runAssessmentTick } from "../backend/dist/ml-jobs.js";
import { reportDigest, verifyReport } from "../backend/dist/reports.js";

const api = apiClient();
const makeId = () => randomUUID().replaceAll("-", "").slice(0, 14);
const infer = inferenceClient();
let pool = createPool("api");
const bootstrapDigest = createHash("sha256").update("explicit synthetic history bootstrap; no ML inference").digest("hex");
const organizations = ["Org1MSP", "Org2MSP"];
const operation = (name, payload) => {
  console.log(JSON.stringify({phase:"4B",name,...payload}));
};

async function write(org, role, path, body, options) {
  const result = await api(org,role,path,body,options);
  assert.equal(result.status,201,JSON.stringify(result.body));
  assert.equal(result.body.outcome,"VALID");
  return result.body.transactionId;
}
const read = (path) => api(1,"reviewer",path);
const status = (pay) => read(`/payments/${pay}`);
const reports = (pay) => read(`/payments/${pay}/risk-reports`);
const waitStatus = (pay, state) => until(() => status(pay), (value) => value.status === 200 && value.body.status === state);
const account = (org, id) => api(org,"account-admin",`/accounts/${id}`);
const balances = async (a,b) => Promise.all([account(1,a),account(2,b)]).then((rows) =>
  rows.map(({body}) => [body.balancePaise,body.reservedPaise]));
const create = (org, id) => write(org,"account-admin","/accounts",{accountId:id,openingBalancePaise:"400000"});
async function bootstrap(run, senderOrg, senderAccountId, receiverAccountId, amountPaise) {
  const paymentId = `syn-bootstrap-${run}-${makeId()}`;
  const creation = await write(senderOrg,"payment-operator","/payments",{
    paymentId,senderAccountId,receiverAccountId,amountPaise,assessmentMode:"bootstrap",
  });
  for (const org of [1,2]) {
    await write(org,"risk-assessor",`/payments/${paymentId}/assessments`,{
      paymentCreationTransactionId:creation,score:0,modelVersion:"synthetic-bootstrap-v1",
      modelDigest:bootstrapDigest,reportHash:bootstrapDigest,
    });
  }
  await waitStatus(paymentId,"SETTLED");
  return paymentId;
}

async function plan(run, high) {
  const a = `syn-ml-${run}-a`, b = `syn-ml-${run}-b`;
  await Promise.all([create(1,a),create(2,b)]);
  const bootstrapPayments = [];
  if (high) {
    const relay = `syn-ml-${run}-relay`, middle = `syn-ml-${run}-middle`;
    await Promise.all([create(1,relay),create(2,middle)]);
    bootstrapPayments.push(await bootstrap(run,2,b,relay,"21000"));
    bootstrapPayments.push(await bootstrap(run,1,relay,middle,"20500"));
    bootstrapPayments.push(await bootstrap(run,2,middle,a,"20000"));
  } else {
    const customer1 = `syn-ml-${run}-customer1`, customer2 = `syn-ml-${run}-customer2`;
    await Promise.all([create(1,customer1),create(1,customer2)]);
    bootstrapPayments.push(await bootstrap(run,1,customer1,b,"150000"));
    bootstrapPayments.push(await bootstrap(run,1,customer2,b,"130000"));
  }
  operation("synthetic_bootstrap_history",{bootstrapPayments});
  const id = `syn-ml-${run}-pay`;
  const tip = (await read("/ledger/status")).body;
  assert.equal(tip.caughtUp,true);
  const now = new Date();
  const cutoff = {blockNumber:tip.nextBlock,transactionPosition:0};
  const edges = await settledEdges(pool,{ from:new Date(now.getTime()-86400000).toISOString(),
    to:new Date(now.getTime()+1).toISOString(),before:cutoff,limit:1000 });
  assert.ok(edges.length < 1000,"Demo preflight needs complete history");
  const choices = ["20000","30000","6800","12000","42000","78000","155000","250000"];
  const predictions=[];
  for (const amountPaise of choices) {
    const payment = {paymentId:id,creationTransactionId:"0".repeat(64),createdAt:now.toISOString().replace("Z","000000Z"),
      senderAccountId:a,receiverAccountId:b,senderMSP:"Org1MSP",receiverMSP:"Org2MSP",amountPaise,currency:"INR"};
    const result = await infer({payment,reservationPosition:cutoff,history:edges},"Org1MSP");
    predictions.push({amountPaise,score:result.report.score});
  }
  const selected = predictions.find((choice) => high ? choice.score >= 6200 : choice.score <= 5700)
    ?? predictions.find((choice) => high ? choice.score >= 6000 : choice.score < 6000);
  operation("model_selected_fixture",{paymentId:id,high,predictions,selected});
  if (!selected) throw new Error("The pinned model did not identify a candidate on the requested side of the threshold");
  const before = await balances(a,b);
  const tx = await write(1,"payment-operator","/payments",{
    paymentId:id,senderAccountId:a,receiverAccountId:b,amountPaise:selected.amountPaise,assessmentMode:"ml",
  });
  await waitStatus(id,"AWAITING_ASSESSMENTS");
  const reserved = await balances(a,b);
  assert.deepEqual(reserved, [[before[0][0],selected.amountPaise],before[1]]);
  return {id,a,b,tx,amount:selected.amountPaise,before,reserved};
}

async function verified(pay, drive = true) {
  const result = await until(async () => {
    const answer = await reports(pay.id);
    assert.equal(answer.status,200,JSON.stringify(answer.body));
    assert.ok(answer.body.items.every((item) => !["FAILED","CONFLICT"].includes(item.state)),JSON.stringify(answer.body.items.map(({msp,state,errorCode})=>({msp,state,errorCode}))));
    if (drive && (answer.body.items.length !== 2 || !answer.body.items.every((item) =>
      item.verification === "VERIFIED" && item.state === "VERIFIED"))) {
      await runAssessmentTick(pool,{ infer });
    }
    return answer.body.items;
  }, (items) => items.length === 2 && items.every((item) => item.state === "VERIFIED" && item.verification === "VERIFIED"),55);
  assert.deepEqual(result.map(({msp})=>msp),organizations);
  assert.equal(result[0].report.score,result[1].report.score);
  assert.equal(result[0].contextDigest,result[1].contextDigest);
  assert.ok(result.every((item)=>preparedIntegrity(item)));
  assert.notEqual(result[0].assessmentTransactionId,result[1].assessmentTransactionId);
  return result;
}

function details(items) {
  return items.map((item) => ({msp:item.msp,score:item.report.score,reportHash:item.reportHash,
    tx:item.assessmentTransactionId,cutoff:item.report.cutoff,modelVersion:item.report.modelVersion,
    indicators:item.observedIndicators,historyRetrievalMs:item.contextMs,inferenceRoundtripMs:item.inferenceMs,
    featureExtractionMs:item.featureMs,predictionMs:item.predictionMs,endToEndMs:Number(item.endToEndMs)}));
}

const expectedSettlement = (pay) => [
  [(BigInt(pay.before[0][0])-BigInt(pay.amount)).toString(),"0"],
  [(BigInt(pay.before[1][0])+BigInt(pay.amount)).toString(),"0"],
];

async function demoCase(name, high, rejection = false) {
  const pay = await plan(makeId(),high);
  const items = await verified(pay);
  const score = items[0].report.score;
  const observed = score >= 6000 ? "HOLD" : "SETTLED";
  await waitStatus(pay.id,observed);
  assert.equal(observed,high ? "HOLD" : "SETTLED",`Actual inference result was ${score} and ${observed}`);
  let terminal = observed;
  if (high) {
    assert.deepEqual(await balances(pay.a,pay.b),pay.reserved);
    const alert = (await read("/alerts?status=HOLD&limit=100")).body.items.find((entry)=>entry.paymentId===pay.id);
    assert.equal(alert.mlAssessments.length,2);
    assert.equal(alert.riskScores.Org1MSP,score);
    terminal = rejection ? "REJECTED" : "SETTLED";
    if (rejection) await write(2,"reviewer",`/payments/${pay.id}/reviews`,{decision:"REJECT",reasonCode:"SUSPECTED_FRAUD"});
    else {
      await write(1,"reviewer",`/payments/${pay.id}/reviews`,{decision:"APPROVE",reasonCode:"VERIFIED_PAYMENT"});
      await waitStatus(pay.id,"HOLD");
      assert.deepEqual(await balances(pay.a,pay.b),pay.reserved);
      await write(2,"reviewer",`/payments/${pay.id}/reviews`,{decision:"APPROVE",reasonCode:"VERIFIED_PAYMENT"});
    }
    await waitStatus(pay.id,terminal);
  }
  const after = await balances(pay.a,pay.b);
  assert.deepEqual(after,rejection ? pay.before : expectedSettlement(pay));
  operation(name,{paymentId:pay.id,reservationTx:pay.tx,amountPaise:pay.amount,observed,terminal,
    balances:{before:pay.before,reserved:pay.reserved,after},assessments:details(items)});
  return {pay,items};
}

try {
  assert.equal(process.env.LS_ML_AUTOMATION,"1");
  const normal = await demoCase("A_SETTLE",false);
  await demoCase("B_HOLD_AND_DUAL_APPROVE",true);
  await demoCase("C_HOLD_AND_REJECT",true,true);

  const unavailable = createServer((_req,res)=>{res.statusCode=503;res.end();});
  unavailable.listen(0,"127.0.0.1");
  await once(unavailable,"listening");
  const pay = await plan(makeId(),false);
  try {
    const blocked = inferenceClient({...process.env,LS_ML_ORIGIN:`http://127.0.0.1:${unavailable.address().port}`});
    await runAssessmentTick(pool,{infer:blocked});
    await runAssessmentTick(pool,{infer:blocked});
    const jobs = (await reports(pay.id)).body.items;
    assert.equal(jobs.length,2);
    assert.ok(jobs.every(({errorCode})=>errorCode==="ML_UNAVAILABLE"));
    await waitStatus(pay.id,"AWAITING_ASSESSMENTS");
    assert.deepEqual(await balances(pay.a,pay.b),pay.reserved);
    const override = await api(1,"risk-assessor",`/payments/${pay.id}/assessments`,{
      paymentCreationTransactionId:pay.tx,score:0,modelVersion:"attempted-override",modelDigest:bootstrapDigest,reportHash:bootstrapDigest,
    });
    assert.equal(override.status,403);
  } finally { await new Promise((resolve)=>unavailable.close(resolve)); }

  await pool.end();
  pool = createPool("api");
  let ambiguousTx;
  await until(async () => {
    await runAssessmentTick(pool,{infer,readCommitCode:async (tx)=>{
      const commit = await tx.submit();
      ambiguousTx = commit.getTransactionId();
      throw new Error("Controlled loss of a real Fabric submission response");
    }});
    return ambiguousTx;
  }, Boolean);
  await pool.end();
  pool = createPool("api");
  const independentWorker = spawn(process.execPath,["backend/dist/ml-worker-main.js"],{stdio:"inherit"});
  const stopped = once(independentWorker,"exit");
  let recovered;
  try { recovered = await verified(pay,false); }
  finally { independentWorker.kill("SIGTERM"); await stopped; }
  assert.ok(recovered.some((item)=>item.assessmentTransactionId===ambiguousTx));
  await waitStatus(pay.id,"SETTLED");
  assert.deepEqual(await balances(pay.a,pay.b),expectedSettlement(pay));
  const graph = await read(`/payments/${pay.id}/graph`);
  assert.equal(graph.status,200);
  assert.ok(graph.body.items.every((edge) => edge.paymentId !== pay.id));
  operation("D_UNAVAILABLE_THEN_RECOVERED",{paymentId:pay.id,reservationTx:pay.tx,terminal:"SETTLED",
    balances:{before:pay.before,reserved:pay.reserved,after:await balances(pay.a,pay.b)},assessments:details(recovered),
    ambiguous:true,reconciledTransactionId:ambiguousTx,workerRestart:true});

  const signer = await connectBank(1,"risk-assessor");
  try {
    const onChain = (await signer.evaluate("GetRiskAssessments",normal.pay.id)).find((item)=>item.assessorMSP==="Org1MSP");
    const original = normal.items[0].report;
    const modified = {...original,score:(original.score+1)%10001};
    assert.equal(verifyReport(original,onChain),true);
    assert.equal(verifyReport(modified,onChain),false);
    operation("E_TAMPER_DETECTED",{paymentId:normal.pay.id,validated:reportDigest(original),modified:reportDigest(modified)});
  } finally { signer.close(); }
} finally { await pool.end(); }
