import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import type { Router } from "express";
import type { Pool } from "pg";
import { CHANNEL } from "./database.js";
import { id } from "./records.js";
import { z } from "zod";
import { HttpError } from "./http-auth.js";
import { mlFixture } from "./ml-fixture.js";
import { inferenceClient } from "./ml-inference.js";

export function attachDashboardDemo(router: Router, pool: Pool, env = process.env) {
  const created = new Map<string,{a:string;b:string}>();
  let busy = false;
  let nextRun = 0;
  const enabled = env.LS_BROWSER_DEMO === "1" && env.LS_ML_AUTOMATION === "1";
  const allowed = (p: {org:number; role:string}) => p.org === 1 && p.role === "payment-operator";
  router.get("/demo/status",(_req,res)=>res.json({enabled:enabled && allowed(res.locals.principal),busy,
    cooldownSeconds: Math.max(0,Math.ceil((nextRun-Date.now())/1000))}));
  router.get("/demo/scenarios/:id/balances",async(req,res)=>{
    if(!enabled || !allowed(res.locals.principal)) throw new HttpError(403,"DEMO_DISABLED","Bank A demo operator required.");
    const fixture=created.get(id.parse(req.params.id));
    if(!fixture) throw new HttpError(404,"DEMO_NOT_ACTIVE","The fixture is unavailable in this demo process.");
    const {rows}=await pool.query(`SELECT a.account_id AS "accountId",a.owner_msp AS "bank",
      a.balance_paise AS "settledPaise",a.reserved_paise AS "reservedPaise"
      FROM accounts a WHERE a.channel=$1 AND ((a.account_id=$2 AND a.owner_msp='Org1MSP')
        OR (a.account_id=$3 AND a.owner_msp='Org2MSP'))
        ORDER BY a.owner_msp`,[CHANNEL,fixture.a,fixture.b]);
    res.json({items:rows});
  });
  router.post("/demo/scenarios",async(req,res)=>{
    if(!enabled || !allowed(res.locals.principal)) throw new HttpError(403,"DEMO_DISABLED","The browser demo requires explicit server enablement and the Bank A payment operator.");
    const {scenario}=z.strictObject({scenario:z.enum(["normal","review","rejection"])}).parse(req.body);
    if(busy || Date.now()<nextRun) throw new HttpError(429,"DEMO_COOLDOWN","A fixture is active or cooling down.");
    busy=true;
    const run=randomUUID().replaceAll("-","").slice(0,14);
    try {
      const {plan}=mlFixture({pool,infer:inferenceClient(env),operation:()=>{},
        makeId:()=>randomUUID().replaceAll("-","").slice(0,14),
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
      if(created.size>=24) created.delete(created.keys().next().value!);
      created.set(fixture.id,{a:fixture.a,b:fixture.b});
      res.status(201).json({...fixture,outcome:"VALID",scenario});
    } catch {
      throw new HttpError(503,"DEMO_PREPARATION_FAILED",`Fixture preparation stopped. Check for indexed synthetic records containing ${run} before starting another run.`);
    } finally {
      busy=false;
      nextRun=Date.now()+10_000;
    }
  });
}
