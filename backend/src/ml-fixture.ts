import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import type { Pool } from "pg";
import { z } from "zod";
import { account as accountRecord, digest, payment as paymentRecord } from "./records.js";
import { settledEdges } from "./graph.js";
import type { inferenceClient } from "./ml-inference.js";

type Reply = { status: number; body: unknown };
const validated = z.object({outcome:z.literal("VALID"),transactionId:digest});
const indexedTip = z.object({caughtUp:z.literal(true),nextBlock:z.string().regex(/^\d+$/)});
export interface DemoPlan {
  id: string;
  a: string;
  b: string;
  amount: string;
  before: string[][];
  bootstrapPayments: string[];
  matchedPreflight: boolean;
}

interface FixtureOptions {
  pool: Pool;
  infer: ReturnType<typeof inferenceClient>;
  api: (org: number, role: string, path: string, body?: object) => Promise<Reply>;
  until: <T>(check: () => Promise<T>, predicate: (value: T) => boolean) => Promise<T>;
  makeId: () => string;
  operation: (name: string, payload: object) => void;
  beforeReservation?: (plan: DemoPlan) => Promise<void>;
}
const bootstrapDigest = createHash("sha256").update("explicit synthetic history bootstrap; no ML inference").digest("hex");

export function mlFixture({pool,infer,api,until,makeId,operation,beforeReservation}: FixtureOptions) {
  async function write(org: number, role: string, path: string, body: object) {
    const result = await api(org,role,path,body);
    if (result.status !== 201) throw new Error("Synthetic fixture write was not validated");
    return validated.parse(result.body).transactionId;
  }
  const read = (path: string) => api(1,"reviewer",path);
  const waitStatus = (pay: string, state: string) => until(() => read(`/payments/${pay}`),
    (value) => value.status === 200 && paymentRecord.safeParse(value.body).data?.status === state);
  const account = (org: number, id: string) => api(org,"account-admin",`/accounts/${id}`);
  const balances = async (a: string,b: string) => Promise.all([account(1,a),account(2,b)]).then((rows) =>
    rows.map(({status,body}) => {
      if (status !== 200) throw new Error("Fixture balance unavailable");
      const account = accountRecord.parse(body);
      return [account.balancePaise,account.reservedPaise];
    }));
  const create = (org: number, id: string) => write(org,"account-admin","/accounts",{accountId:id,openingBalancePaise:"400000"});
  async function bootstrap(run: string, senderOrg: number, senderAccountId: string, receiverAccountId: string, amountPaise: string) {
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

  async function plan(run: string, high: boolean, waitReservation = true) {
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
    const tip = indexedTip.parse((await until(() => read("/ledger/status"), (value) => indexedTip.safeParse(value.body).success)).body);
    const now = new Date();
    const cutoff = {blockNumber:tip.nextBlock,transactionPosition:0};
    const edges = await settledEdges(pool,{ from:new Date(now.getTime()-86400000).toISOString(),
      to:new Date(now.getTime()+1).toISOString(),before:cutoff,limit:1000 });
    assert.ok(edges.length < 1000,"Demo preflight needs complete history");
    const choices = ["20000","30000","6800","12000","42000","78000","155000","250000"];
    const predictions=[];
    for (const amountPaise of choices) {
      const payment = {paymentId:id,creationTransactionId:"0".repeat(64),createdAt:now.toISOString().replace("Z","000000Z"),
        senderAccountId:a,receiverAccountId:b,senderMSP:"Org1MSP" as const,receiverMSP:"Org2MSP" as const,amountPaise,currency:"INR" as const};
      const result = await infer({payment,reservationPosition:cutoff,history:edges},"Org1MSP");
      predictions.push({amountPaise,score:result.report.score});
    }
    const selected = predictions.find((choice) => high ? choice.score >= 6200 : choice.score <= 5700)
      ?? predictions.find((choice) => high ? choice.score >= 6000 : choice.score < 6000);
    operation("model_selected_fixture",{paymentId:id,high,predictions,selected});
    if (!selected && waitReservation) throw new Error("The pinned model did not identify a candidate on the requested side of the threshold");
    const amount = (selected ?? predictions[0]).amountPaise;
    const before = await balances(a,b);
    const planned: DemoPlan = {id,a,b,amount,before,bootstrapPayments,matchedPreflight:Boolean(selected)};
    await beforeReservation?.(planned);
    const tx = await write(1,"payment-operator","/payments",{
      paymentId:id,senderAccountId:a,receiverAccountId:b,amountPaise:amount,assessmentMode:"ml",
    });
    if (waitReservation) await waitStatus(id,"AWAITING_ASSESSMENTS");
    const reserved = waitReservation ? await balances(a,b) : undefined;
    if (reserved) assert.deepEqual(reserved, [[before[0][0],amount],before[1]]);
    return {...planned,tx,reserved};
  }
  return {plan,balances};
}
