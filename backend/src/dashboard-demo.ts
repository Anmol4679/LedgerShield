import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import type { Router } from "express";
import type { Pool } from "pg";
import { z } from "zod";
import { CHANNEL } from "./database.js";
import { HttpError } from "./http-auth.js";
import type { Principal } from "./http-auth.js";
import { mlFixture } from "./ml-fixture.js";
import type { DemoPlan } from "./ml-fixture.js";
import { inferenceClient } from "./ml-inference.js";
import { id } from "./records.js";
import type { Payment } from "./records.js";

const scenarioSchema = z.enum(["normal","review","rejection"]);
type DemoRun = {
  scenario: z.infer<typeof scenarioSchema>;
  run_name: string;
  plan: DemoPlan | null;
  reservation_tx: string | null;
  failed: boolean;
  started_at: Date;
  payment: Payment | null;
  balances: {accountId:string;bank:string;settledPaise:string;reservedPaise:string}[];
};
const canPrepare = (actor: Principal) => actor.org === 1 && actor.role === "payment-operator";

export function attachDashboardDemo(router: Router, pool: Pool, env = process.env) {
  let busy = false;
  let nextRun = 0;
  const enabled = env.LS_BROWSER_DEMO === "1" && env.LS_ML_AUTOMATION === "1";

  async function findRun(key: string, byPayment = false) {
    const {rows:[run]} = await pool.query<DemoRun>(`
      SELECT d.scenario,d.run_name,d.plan,d.reservation_tx,d.failed,d.started_at,p.record AS payment,
        coalesce(b.items,'[]'::json) AS balances
      FROM ledgershield_offchain.browser_demo_runs d
      LEFT JOIN payments p ON p.channel=d.channel AND p.payment_id=d.plan->>'id'
        AND p.sender_account_id=d.plan->>'a' AND p.receiver_account_id=d.plan->>'b'
        AND p.sender_msp='Org1MSP' AND p.receiver_msp='Org2MSP'
        AND (d.reservation_tx IS NULL OR p.creation_tx=d.reservation_tx)
      LEFT JOIN LATERAL (
        SELECT json_agg(json_build_object('accountId',a.account_id,'bank',a.owner_msp,
          'settledPaise',a.balance_paise::text,'reservedPaise',a.reserved_paise::text) ORDER BY a.owner_msp) AS items
        FROM accounts a WHERE a.channel=d.channel AND (
          (a.account_id=p.sender_account_id AND a.owner_msp=p.sender_msp) OR
          (a.account_id=p.receiver_account_id AND a.owner_msp=p.receiver_msp))
      ) b ON true
      WHERE d.channel=$1 AND ${byPayment ? "d.plan->>'id'=$2" : "d.request_key=$2"}`, [CHANNEL,key]);
    return run;
  }

  router.get("/demo/status",(_req,res)=>res.json({enabled:enabled && canPrepare(res.locals.principal),busy,
    cooldownSeconds:Math.max(0,Math.ceil((nextRun-Date.now())/1000))}));

  router.get("/demo/runs/:key",async(req,res)=>{
    const actor: Principal = res.locals.principal;
    if(!enabled || (!canPrepare(actor) && actor.role!=="reviewer")) {
      throw new HttpError(403,"DEMO_ROLE_REQUIRED","Use the Bank A payment operator or a participating reviewer.");
    }
    const run=await findRun(z.uuid().parse(req.params.key));
    if(!run || (!canPrepare(actor) && (!run.payment ||
      ![run.payment.senderMSP,run.payment.receiverMSP].includes(actor.msp)))) {
      throw new HttpError(404,"DEMO_NOT_FOUND","The indexed demo fixture is unavailable for this session.");
    }
    const tx = run.payment?.creationTransactionId ?? run.reservation_tx;
    const state = run.payment ? "INDEXED" : tx ? "AWAITING_INDEX" :
      run.failed ? "UNCONFIRMED" : Date.now()-run.started_at.getTime()>180_000 ? "UNCONFIRMED" : "PREPARING";
    res.json({state,scenario:run.scenario,runName:run.run_name,plan:run.plan,tx,payment:run.payment,balances:run.balances});
  });

  router.get("/demo/scenarios/:id/balances",async(req,res)=>{
    if(!enabled || !canPrepare(res.locals.principal)) throw new HttpError(403,"DEMO_DISABLED","Bank A demo operator required.");
    const run=await findRun(id.parse(req.params.id),true);
    if(!run) throw new HttpError(404,"DEMO_NOT_ACTIVE","The fixture is unavailable.");
    res.json({items:run.balances});
  });

  router.post("/demo/scenarios",async(req,res)=>{
    if(!enabled || !canPrepare(res.locals.principal)) throw new HttpError(403,"DEMO_DISABLED","The browser demo requires explicit server enablement and the Bank A payment operator.");
    const {scenario}=z.strictObject({scenario:scenarioSchema}).parse(req.body);
    const key=z.uuid().optional().parse(req.get("idempotency-key")) ?? randomUUID();
    const existing=await findRun(key);
    if(existing) {
      if(existing.scenario!==scenario) throw new HttpError(409,"IDEMPOTENCY_KEY_REUSED","This request was already used for a different scenario.");
      const tx=existing.payment?.creationTransactionId ?? existing.reservation_tx;
      if(existing.plan && tx) res.status(201).json({...existing.plan,tx,outcome:"VALID",scenario});
      else res.status(202).json({outcome:"PENDING"});
      return;
    }
    if(busy || Date.now()<nextRun) throw new HttpError(429,"DEMO_COOLDOWN","Another fixture is active or cooling down. Try this same request again shortly.");
    busy=true;
    const run=randomUUID().replaceAll("-","").slice(0,14);
    let started=false;
    try {
      const inserted=await pool.query(`INSERT INTO ledgershield_offchain.browser_demo_runs
        (channel,request_key,run_name,scenario) VALUES ($1,$2,$3,$4) ON CONFLICT(channel,request_key) DO NOTHING`,
        [CHANNEL,key,run,scenario]);
      started=Boolean(inserted.rowCount);
      if(!started) {
        const concurrent=await findRun(key);
        if(concurrent?.scenario!==scenario) throw new HttpError(409,"IDEMPOTENCY_KEY_REUSED","This request was already used for a different scenario.");
        res.status(202).json({outcome:"PENDING"});
        return;
      }
      const {plan}=mlFixture({pool,infer:inferenceClient(env),operation:()=>{},
        makeId:()=>randomUUID().replaceAll("-","").slice(0,14),
        async beforeReservation(plan) {
          await pool.query("UPDATE ledgershield_offchain.browser_demo_runs SET plan=$3 WHERE channel=$1 AND request_key=$2",
            [CHANNEL,key,plan]);
        },
        async until(check,predicate) {
          const end=Date.now()+20_000;
          do {
            const result=await check();
            if(predicate(result)) return result;
            await sleep(400);
          } while(Date.now()<end);
          throw new Error("Projection timeout");
        },
        async api(org,role,path,body) {
          const authorization=env[`LS_TOKEN_ORG${org}_${role.toUpperCase().replaceAll("-","_")}`];
          if(!authorization) throw new Error("Fixture identity unavailable");
          const response=await fetch("http://127.0.0.1:3001/api"+path,{
            method:body?"POST":"GET",signal:AbortSignal.timeout(30_000),redirect:"error",
            headers:{Authorization:"Bearer "+authorization,...(body?{"Content-Type":"application/json","Idempotency-Key":randomUUID()}: {})},
            body:body?JSON.stringify(body):undefined,
          });
          return {status:response.status,body:await response.json()};
        },
      });
      const fixture=await plan(run,scenario!=="normal",false);
      await pool.query("UPDATE ledgershield_offchain.browser_demo_runs SET reservation_tx=$3 WHERE channel=$1 AND request_key=$2",
        [CHANNEL,key,fixture.tx]);
      res.status(201).json({...fixture,outcome:"VALID",scenario});
    } catch(error) {
      if(error instanceof HttpError) throw error;
      if(started) await pool.query("UPDATE ledgershield_offchain.browser_demo_runs SET failed=true WHERE channel=$1 AND request_key=$2",
        [CHANNEL,key]).catch(()=>{});
      throw new HttpError(503,"DEMO_PREPARATION_FAILED",`The reservation is unconfirmed. Check for indexed synthetic records containing ${run}.`);
    } finally {
      busy=false;
      if(started) nextRun=Date.now()+10_000;
    }
  });
}
