import { z } from "zod";
import { useRead, queryString } from "./api";
import { assessment, alert, demoResult, edge, event, hash, list, org, page, payment, report, review } from "./contracts";

export const banks = ["Org1MSP","Org2MSP"] as const;
export type Scenario = "normal" | "review" | "rejection";
const storeKey = "ls-guided-demo-v1";
const storageSchema = z.strictObject({
  step:z.number().int().min(0).max(7),
  keys:z.object({normal:z.uuid().optional(),review:z.uuid().optional(),rejection:z.uuid().optional()}),
  attempts:z.record(z.string().regex(/^(review|rejection):Org[12]MSP$/),z.number().int().nonnegative()),
});
export type DemoProgress = z.infer<typeof storageSchema>;
export const initialProgress: DemoProgress = {step:0,keys:{},attempts:{}};
export function loadProgress() {
  try { return storageSchema.parse(JSON.parse(sessionStorage.getItem(storeKey) ?? "null")); }
  catch { return initialProgress; }
}
export function storeProgress(progress:DemoProgress) {
  sessionStorage.setItem(storeKey,JSON.stringify(progress));
}

const amount = z.string().regex(/^\d+$/);
const balance = z.object({accountId:z.string(),bank:org,settledPaise:amount,reservedPaise:amount});
const runSchema = z.object({
  state:z.enum(["INDEXED","AWAITING_INDEX","PREPARING","UNCONFIRMED"]),runName:z.string(),
  plan:demoResult.omit({tx:true,scenario:true}).nullable(),
  tx:hash.nullable(),payment:payment.nullable(),balances:z.array(balance),
});
export type GuidedRun = z.infer<typeof runSchema>;
export const startResult = z.union([demoResult,z.object({outcome:z.literal("PENDING")})]);
export const guidedHealth = z.object({express:z.boolean(),postgres:z.boolean(),fabric:z.boolean(),indexer:z.boolean(),
  worker:z.boolean(),inference:z.boolean()});
export const historical = z.object({items:z.array(edge),
  cutoff:z.object({blockNumber:amount,transactionPosition:z.number().int()})});
const lifecycle = page(event.extend({payload:z.object({status:z.string().optional()}).passthrough()}));

export function useRun(key:string|undefined, active:boolean) {
  return useRead("/demo/runs/"+key,runSchema,{enabled:!!key,poll:active?2800:undefined,errorPoll:3500});
}

export function useEvidence(id:string|undefined, options:{scores:boolean;reports:boolean;reviews:boolean;alert:boolean;poll:boolean}) {
  const path = "/payments/"+id;
  const poll = options.poll?3800:undefined;
  return {
    scores: useRead(path+"/assessments",list(assessment),{enabled:!!id&&options.scores,poll}),
    reports: useRead(path+"/risk-reports",list(report),{enabled:!!id&&options.reports,poll:poll&&6000}),
    reviews: useRead(path+"/reviews",list(review),{enabled:!!id&&options.reviews,poll}),
    events: useRead(path+"/history",lifecycle,{enabled:!!id&&options.reviews,poll}),
    alerts: useRead("/alerts"+queryString({q:id,limit:5}),page(alert),{enabled:!!id&&options.alert,poll}),
  };
}

export function balanceProof(run:GuidedRun|undefined) {
  if(!run?.payment || !run.plan || run.plan.before.length!==2) return false;
  const [sender,receiver] = banks.map(bank=>run.balances.find(row=>row.bank===bank));
  if(!sender || !receiver) return false;
  const [a,b] = run.plan.before;
  const delta=BigInt(run.payment.amountPaise);
  const settled=run.payment.status==="SETTLED";
  const held=run.payment.status==="HOLD"||run.payment.status==="AWAITING_ASSESSMENTS";
  return BigInt(sender.settledPaise)===BigInt(a[0])-(settled?delta:0n)
    && BigInt(receiver.settledPaise)===BigInt(b[0])+(settled?delta:0n)
    && BigInt(sender.reservedPaise)===BigInt(a[1])+(held?delta:0n)
    && BigInt(receiver.reservedPaise)===BigInt(b[1]);
}
