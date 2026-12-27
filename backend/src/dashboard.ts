import { readFile, stat } from "node:fs/promises";
import { resolve } from "node:path";
import { peer } from "@hyperledger/fabric-protos";
import type { Router, Response } from "express";
import type { Pool } from "pg";
import { z } from "zod";
import { CHANNEL } from "./database.js";
import { connectBank, connectReader, ledgerHeight } from "./fabric.js";
import { HttpError } from "./http-auth.js";
import type { Principal } from "./http-auth.js";
import { workerStatus } from "./ml-jobs.js";
import { digest, id, timestamp } from "./records.js";

const actor = (res: Response): Principal => res.locals.principal;
const scope = "(p.sender_msp=$2 OR p.receiver_msp=$2)";
const dates = { from: timestamp.optional(), to: timestamp.optional() };
const order = "(t.block_number,t.tx_position,e.event_position)";
const artifactDir = resolve(import.meta.dirname,"../../.phase4a/run-v2");
const chartNames = ["model-comparison","confusion-matrices","precision-recall","roc","graph-feature-importance"] as const;
const metrics = z.object({
  dataset: z.object({ generatorVersion:z.string(), datasetSha256:digest, config:z.record(z.string(),z.number()) }),
  trainingSeed:z.number(), panels:z.record(z.string(),z.object({ rows:z.number(), suspicious:z.number(), normal:z.number() })),
  models:z.array(z.object({ schema:z.string(), operational:z.object({
    accuracy:z.number(), precision:z.number(), recall:z.number(), f1:z.number(), averagePrecision:z.number(), rocAuc:z.number(),
    confusionMatrix:z.array(z.array(z.number())), falseNegatives:z.number(), falsePositives:z.number(), threshold:z.number(),
  }) })).length(2),
  graphImpurityImportance:z.record(z.string(),z.number()),
});
const modelInfo = z.object({ available:z.boolean(), modelVersion:z.string().optional(), modelDigest:digest.optional(),
  featureSchemaVersion:z.string().optional() });

export function attachDashboard(api: Router, pool: Pool) {
  api.get("/session", (_req,res) => res.json({ principal: actor(res) }));

  api.get("/dashboard/activity", async (req,res) => {
    const f = z.strictObject(dates).parse(req.query);
    if (f.from && f.to && Date.parse(f.from) >= Date.parse(f.to)) {
      throw new HttpError(400,"INVALID_RANGE","Choose an end date after the start date.");
    }
    const selected = `SELECT p.* FROM payments p WHERE p.channel=$1 AND ${scope}
      AND ($3::timestamptz IS NULL OR p.created_at >= $3) AND ($4::timestamptz IS NULL OR p.created_at < $4)`;
    const params = [CHANNEL,actor(res).msp,f.from ?? null,f.to ?? null];
    const {rows:[row]} = await pool.query(`WITH visible AS (${selected})
      SELECT
        (SELECT coalesce(json_agg(s ORDER BY s.status),'[]') FROM (
          SELECT status,count(*)::text AS count,sum(amount_paise)::text AS "amountPaise" FROM visible GROUP BY status
        ) s) AS "byStatus",
        (SELECT coalesce(json_agg(d ORDER BY d.date),'[]') FROM (
          SELECT to_char(date_trunc((SELECT CASE WHEN max(created_at)-min(created_at) < interval '36 hours'
            THEN 'hour' ELSE 'day' END FROM visible),created_at AT TIME ZONE 'UTC'),'YYYY-MM-DD HH24:MI') AS date,
            count(*)::text AS count,(count(*) FILTER (WHERE status='SETTLED'))::text AS settled
          FROM visible GROUP BY 1 ORDER BY 1 DESC LIMIT 90
        ) d) AS activity,
        (SELECT coalesce(json_agg(b ORDER BY b.bank),'[]') FROM (
          SELECT sender_msp AS bank,count(*)::text AS count FROM visible GROUP BY sender_msp
        ) b) AS participation,
        (SELECT coalesce(json_agg(r ORDER BY r.bucket),'[]') FROM (
          SELECT least(9,a.score/1000)*10 AS bucket,
            (CASE WHEN m.payment_id IS NULL THEN 'manual' ELSE 'ml' END) AS source,count(*)::text AS count
          FROM visible v JOIN risk_assessments a USING(channel,payment_id)
          LEFT JOIN ledgershield_offchain.ml_prepared_reports m
            ON m.channel=a.channel AND m.payment_id=a.payment_id AND m.msp=a.assessor_msp AND m.report_hash=a.record->>'reportHash'
          GROUP BY 1,2
        ) r) AS risk,
        (SELECT count(*)::text FROM visible v JOIN fraud_alerts a USING(channel,payment_id) WHERE a.status='HOLD') AS "openAlerts",
        (SELECT coalesce(json_agg(s.record),'[]') FROM (SELECT record FROM visible ORDER BY created_at DESC,payment_id LIMIT 6) s) AS recent,
        (SELECT coalesce(json_agg(s.record),'[]') FROM (SELECT v.record FROM visible v JOIN fraud_alerts a USING(channel,payment_id)
          ORDER BY a.opened_at DESC,v.payment_id LIMIT 5) s) AS suspicious`,params);
    res.json(row);
  });

  api.get("/ledger/events",async(req,res)=>{
    const {q,offset} = z.strictObject({q:z.string().min(1).max(64).optional(),
      offset:z.string().regex(/^\d{1,7}$/).transform(Number).default(0)}).parse(req.query);
    const {rows}=await pool.query(`SELECT t.block_number AS "blockNumber",t.tx_position AS "transactionPosition",
      t.transaction_id AS "transactionId",t.ledger_timestamp AS timestamp,e.event_position AS "eventPosition",
      e.event_name AS event,e.record_id AS "recordId",p.payment_id AS "paymentId",'VALID' AS validation
      FROM ledger_events e JOIN ledger_transactions t USING(channel,transaction_id)
      LEFT JOIN payments p ON p.channel=e.channel AND p.payment_id=e.record_id AND e.event_name <> 'SyntheticAccountOpened'
      LEFT JOIN accounts a ON a.channel=e.channel AND a.account_id=e.record_id AND e.event_name='SyntheticAccountOpened'
      WHERE e.channel=$1 AND (${scope} OR a.owner_msp=$2)
        AND ($3::text IS NULL OR strpos(e.record_id,$3)>0 OR strpos(t.transaction_id,$3)>0 OR t.block_number::text=$3)
      ORDER BY ${order} DESC LIMIT 26 OFFSET $4`,[CHANNEL,actor(res).msp,q ?? null,offset]);
    res.json({items:rows.slice(0,25),page:{offset,limit:25,nextOffset:rows.length>25?offset+25:null}});
  });

  api.get("/graph/settled",async(req,res)=>{
    const f=z.strictObject({...dates,account:id.optional()}).parse(req.query);
    if(f.from && f.to && Date.parse(f.from)>=Date.parse(f.to)) throw new HttpError(400,"INVALID_RANGE","Choose a valid time range.");
    const {rows}=await pool.query(`SELECT payment_id AS "paymentId",sender_account_id AS "senderAccountId",
      receiver_account_id AS "receiverAccountId",sender_msp AS "senderMSP",receiver_msp AS "receiverMSP",
      amount_paise AS "amountPaise",record->'settlement'->>'timestamp' AS "settledAt",
      settled_block AS "blockNumber",settled_position AS "transactionPosition"
      FROM payments p WHERE p.channel=$1 AND ${scope} AND status='SETTLED'
        AND ($3::timestamptz IS NULL OR settled_at >= $3) AND ($4::timestamptz IS NULL OR settled_at < $4)
        AND ($5::text IS NULL OR sender_account_id=$5 OR receiver_account_id=$5)
      ORDER BY settled_block DESC,settled_position DESC LIMIT 251`,
      [CHANNEL,actor(res).msp,f.from ?? null,f.to ?? null,f.account ?? null]);
    res.json({items:rows.slice(0,250),truncated:rows.length>250});
  });

  api.get("/system/dependencies",async(_req,res)=>{
    const role = actor(res).role;
    const peerHeight = async (org: 1 | 2) => {
        const client=await connectBank(org,role);
        try {return (await ledgerHeight(client)).toString();} finally {client.close();}
    };
    const checks = await Promise.allSettled([peerHeight(1),peerHeight(2),
      (async()=>{
        const client=await connectReader();
        try {
          const args=new peer.lifecycle.QueryChaincodeDefinitionArgs();
          args.setName("ledgershield");
          const bytes=await client.network.getContract("_lifecycle").evaluateTransaction("QueryChaincodeDefinition",args.serializeBinary());
          const result=peer.lifecycle.QueryChaincodeDefinitionResult.deserializeBinary(bytes);
          return {version:result.getVersion(),sequence:result.getSequence()};
        } finally {client.close();}
      })(),
      (async()=>{
        const response=await fetch("http://127.0.0.1:8000/v1/models",{signal:AbortSignal.timeout(2500),redirect:"error"});
        if(!response.ok) throw new Error("Inference health failed");
        return modelInfo.parse(await response.json());
      })(),
      role === "reviewer" ? workerStatus(pool) : Promise.resolve(null),
    ] as const);
    const [a,b,definition,model,worker]=checks;
    res.json({observedAt:new Date().toISOString(),channel:CHANNEL,express:"up",
      peers:[a,b].map((value,i)=>({bank:`Org${i+1}MSP`,status:value.status==="fulfilled"?"up":"unavailable",
        height:value.status==="fulfilled"?value.value:null})),
      chaincode:definition.status==="fulfilled"?definition.value:null,
      ml:model.status==="fulfilled"?{status:"up",...model.value}:{status:"unavailable",available:false},
      worker:worker.status==="fulfilled"?worker.value:null});
  });

  api.get("/research/metrics",async(_req,res)=>{
    const file=resolve(artifactDir,"metrics.json");
    try {
      if((await stat(file)).size>512_000) throw new Error("Artifact size");
      const data=metrics.parse(JSON.parse(await readFile(file,"utf8")));
      res.json({...data,charts:(await Promise.all(chartNames.map(async name=>{
        try {return (await stat(resolve(artifactDir,name+".svg"))).size<=2_000_000?name:null;} catch {return null;}
      }))).filter(Boolean)});
    } catch {throw new HttpError(404,"RESEARCH_UNAVAILABLE","The validated Phase 4A experiment artifact is unavailable.");}
  });
  api.get("/research/charts/:name",async(req,res)=>{
    const name=z.enum(chartNames).parse(req.params.name);
    const file=resolve(artifactDir,name+".svg");
    try {
      if((await stat(file)).size>2_000_000) throw new Error("Artifact size");
      res.set("Content-Security-Policy","sandbox; default-src 'none'; style-src 'unsafe-inline'");
      res.type("image/svg+xml").send(await readFile(file));
    } catch {throw new HttpError(404,"CHART_UNAVAILABLE","This experiment chart is unavailable.");}
  });
}
