import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { test } from "node:test";
import { mkdir, writeFile } from "node:fs/promises";
import { createPool } from "../../backend/dist/database.js";
import { connectBank } from "../../backend/dist/fabric.js";
import { committedReservation, historicalContext, immutableTerms } from "../../backend/dist/ml-context.js";
import { apiClient } from "../../scripts/phase3-client.mjs";

test("real Fabric, PostgreSQL and FastAPI live ML workflow", {timeout:240_000}, async(t)=>{
  const {stdout} = await (async () => {
    await mkdir(".phase4b",{recursive:true,mode:0o700});
    try {
      const output = await promisify(execFile)(process.execPath,["scripts/demo-ml.mjs"],{timeout:220_000,maxBuffer:1_000_000});
      await writeFile(".phase4b/live-test.jsonl",output.stdout,{mode:0o600});
      return output;
    } catch (error) {
      if (error.stdout) await writeFile(".phase4b/live-test-failed.jsonl",error.stdout,{mode:0o600});
      throw error;
    }
  })();
  const records=stdout.trim().split("\n").map((line)=>JSON.parse(line));
  const names=["A_SETTLE","B_HOLD_AND_DUAL_APPROVE","C_HOLD_AND_REJECT","D_UNAVAILABLE_THEN_RECOVERED","E_TAMPER_DETECTED"];
  const result=Object.fromEntries(names.map((name)=>[name,records.find((entry)=>entry.name===name)]));
  assert.ok(Object.values(result).every(Boolean));
  for (const name of names.slice(0,4)) {
    const {paymentId,assessments,terminal} = result[name];
    assert.deepEqual(assessments.map(({msp})=>msp),["Org1MSP","Org2MSP"]);
    assert.equal(assessments[0].score,assessments[1].score);
    assert.equal(assessments[0].modelVersion,assessments[1].modelVersion);
    assert.notEqual(assessments[0].reportHash,assessments[1].reportHash);
    assert.equal(terminal,name==="C_HOLD_AND_REJECT"?"REJECTED":"SETTLED");
    t.diagnostic(`${name} ${paymentId} scores ${assessments.map(({score})=>score).join(", ")}`);
  }
  assert.ok(result.D_UNAVAILABLE_THEN_RECOVERED.ambiguous);
  assert.ok(result.D_UNAVAILABLE_THEN_RECOVERED.workerRestart);
  assert.notEqual(result.E_TAMPER_DETECTED.validated,result.E_TAMPER_DETECTED.modified);

  const pool=createPool("api"), reader=await connectBank(1,"risk-assessor");
  t.after(async()=>{reader.close();await pool.end();});
  const sample=result.A_SETTLE.paymentId;
  const payment=immutableTerms(await reader.evaluate("GetPayment",sample));
  const {cutoff,hash}=await committedReservation(reader,payment);
  await t.test("real historical context excludes the candidate and later settlements",async()=>{
    const context=await historicalContext(pool,payment,cutoff,hash);
    assert.ok(context.history.length>0);
    assert.ok(context.history.every((edge)=>edge.paymentId!==sample && (
      BigInt(edge.blockNumber)<BigInt(cutoff.blockNumber) ||
      (edge.blockNumber===cutoff.blockNumber && edge.transactionPosition<cutoff.transactionPosition))));
    assert.ok(!context.history.some((edge)=>edge.paymentId===result.B_HOLD_AND_DUAL_APPROVE.paymentId));
  });

  await t.test("a missing reservation position or inconsistent block hash fails closed",async()=>{
    await assert.rejects(()=>historicalContext(pool,payment,{...cutoff,transactionPosition:2147483647},hash),/PROJECTION_INCOMPLETE/);
    await assert.rejects(()=>historicalContext(pool,payment,cutoff,"0".repeat(64)),/PROJECTION_HASH_MISMATCH/);
  });

  await t.test("replayed scheduling left exactly two immutable assessments and ignored prior reservations",async()=>{
    const stats=await pool.query(`SELECT count(*)::int AS jobs,count(DISTINCT msp)::int AS banks
      FROM ledgershield_offchain.ml_jobs WHERE payment_id=$1 AND state='VERIFIED'`,[sample]);
    assert.deepEqual(stats.rows[0],{jobs:2,banks:2});
    const legacy=await pool.query(`SELECT count(*)::int AS unexpected FROM ledgershield_offchain.ml_jobs
      WHERE payment_id NOT LIKE 'syn-ml-%'`);
    assert.equal(legacy.rows[0].unexpected,0);
    const response=await apiClient()(2,"reviewer",`/payments/${sample}/risk-reports`);
    assert.equal(response.status,200);
    assert.ok(response.body.items.every(({verification})=>verification==="VERIFIED"));
  });
});
