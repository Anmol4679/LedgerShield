import { test, expect } from "@playwright/test";
import { mkdir, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";

const screenshots = process.env.LS_CAPTURE_GUIDED === "1";
const folder = "docs/screenshots/guided";
const headings = ["System verification", "Normal payment", "Suspicious payment",
  "Money flow visualization", "Dual-bank approval", "Payment rejection",
  "Blockchain integrity verification", "Research results and conclusion"];
const credential = (bank, role) => {
  const value = process.env["LS_TOKEN_ORG" + bank + "_" + role];
  if (!value) throw new Error("The existing local demo credentials are required.");
  return value;
};
async function authenticate(page, bank, role) {
  await page.getByLabel("Demo access token").fill(credential(bank, role));
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("navigation", { name: "Application modes" })).toBeVisible();
}
async function api(page, path, bank, role, body, key, headers = {}) {
  const response = await page.request.fetch("/api"+path, {
    method: body ? "POST" : "GET", ...(body ? { data: body } : {}),
    headers: { Authorization: "Bearer "+credential(bank, role),
      ...(body ? { "Idempotency-Key": key ?? randomUUID() } : {}), ...headers },
  });
  return { status: response.status(), data: await response.json() };
}
const heading = (page, step) => page.getByRole("heading", { name: headings[step-1], exact: true });
const next = (page) => page.getByRole("button", { name: "Next", exact: true });
async function advance(page, step) {
  await expect(next(page)).toBeEnabled({ timeout: 90_000 });
  await next(page).click();
  await expect(heading(page, step)).toBeFocused();
}
async function shot(page, name) {
  if (screenshots) await page.screenshot({ path: folder+"/"+name+".png", fullPage: true, animations: "disabled" });
}
async function start(page, label) {
  const button = page.getByRole("button", { name: label, exact: true });
  await expect(button).toBeEnabled({ timeout: 30_000 });
  const request = page.waitForRequest(item => item.method()==="POST" && item.url().endsWith("/api/demo/scenarios"));
  await button.click();
  return (await request).headers()["idempotency-key"];
}
async function settledOrHeld(page, key, state, bank=1, role="PAYMENT_OPERATOR") {
  await expect(page.locator(".guide-transfer .pill")).toHaveText({SETTLED:"Settled",HOLD:"On hold",REJECTED:"Rejected"}[state],
    {timeout:100_000});
  const {status,data}=await api(page,"/demo/runs/"+key,bank,role);
  expect(status,data.error?.code).toBe(200);
  expect(data.payment.status).toBe(state);
  return data;
}
async function switchTo(page, bank, role, name, step) {
  await page.getByRole("button", { name, exact: true }).click();
  await expect(page.getByLabel("Demo access token")).toBeVisible();
  await authenticate(page, bank, role);
  await expect(heading(page, step)).toBeVisible();
}
async function decide(page, verb, actor) {
  await page.getByRole("button", { name: verb+" as Bank "+actor, exact: true }).click();
  const confirmation = verb==="Approve" ? "Confirm approval" : "Confirm rejection";
  await expect(page.getByRole("dialog", { name: confirmation })).toBeVisible();
  const received = page.waitForResponse(item => item.request().method()==="POST" && item.url().endsWith("/reviews"));
  await page.getByRole("button", { name: confirmation, exact: true }).click();
  const response = await received;
  const result = await response.json();
  expect(response.status(), result.error?.message).toBe(201);
  expect(result.outcome).toBe("VALID");
  return result.transactionId;
}
function deltas(run) {
  return run.balances.map((row, index) => [
    (BigInt(row.settledPaise)-BigInt(run.plan.before[index][0])).toString(),
    (BigInt(row.reservedPaise)-BigInt(run.plan.before[index][1])).toString(),
  ]);
}
async function proofs(page, id) {
  await expect.poll(async ()=>(await api(page, "/payments/"+id+"/risk-reports", 1, "REVIEWER")).data.items?.map(report=>report.verification),
    {timeout:30_000,intervals:[1000,2000,3000]}).toEqual(["VERIFIED","VERIFIED"]);
  const result = await api(page, "/payments/"+id+"/risk-reports", 1, "REVIEWER");
  expect(result.status).toBe(200);
  expect(result.data.items.map(report=>report.verification)).toEqual(["VERIFIED","VERIFIED"]);
  return result.data.items.map(report => ({
    bank:report.msp, score:report.report.score, hash:report.onChainReportHash,
    transaction:report.assessmentTransactionId, model:report.report.modelVersion,
  }));
}

test("guided demonstration through live Fabric, trained inference and distinct reviewer sessions", async ({page}) => {
  test.setTimeout(380_000);
  await page.goto("/");
  await authenticate(page, 1, "PAYMENT_OPERATOR");
  await expect(heading(page, 1)).toBeVisible();
  await expect(page.getByText("Bank A · Payment operator", {exact:true})).toBeVisible();
  await expect(next(page)).toBeDisabled();
  await page.getByRole("button", { name:"Check System", exact:true }).click();
  await expect(page.locator(".guide-health li").filter({hasText:"Online"})).toHaveCount(6);
  await shot(page, "01-verification-light");
  await advance(page, 2);
  const normalKey = await start(page, "Initiate normal payment");
  const normal=await settledOrHeld(page, normalKey, "SETTLED");
  const normalProofs=await proofs(page, normal.payment.paymentId);
  expect(normalProofs.every(row=>row.score<6000)).toBe(true);
  expect(deltas(normal)).toEqual([["-"+normal.plan.amount,"0"],[normal.plan.amount,"0"]]);
  const duplicate=await api(page, "/demo/scenarios", 1, "PAYMENT_OPERATOR", {scenario:"normal"}, normalKey);
  expect(duplicate.status).toBe(201);
  expect(duplicate.data.id).toBe(normal.payment.paymentId);
  expect(duplicate.data.tx).toBe(normal.tx);
  expect((await api(page, "/demo/scenarios",1,"PAYMENT_OPERATOR",{scenario:"review"},normalKey)).status).toBe(409);
  const wrongBank=await api(page,"/payments",1,"PAYMENT_OPERATOR",{
    paymentId:"syn-ml-guide-denied-"+randomUUID(),senderAccountId:normal.plan.b,receiverAccountId:normal.plan.a,
    amountPaise:"100",assessmentMode:"ml",
  });
  expect(wrongBank.status,wrongBank.data.error?.code).toBe(403);
  await page.reload();
  await authenticate(page, 1, "PAYMENT_OPERATOR");
  await expect(heading(page, 2)).toBeVisible();
  await page.getByRole("button", {name:"Resume demonstration"}).click();
  await expect(page.getByRole("button", {name:"Initiate normal payment"})).toHaveCount(0);
  await expect(page.getByTitle(normal.tx, {exact:true})).toBeVisible();
  await shot(page, "02-normal-light");
  await advance(page, 3);
  const heldKey=await start(page,"Initiate suspicious payment");
  const held=await settledOrHeld(page,heldKey,"HOLD");
  const heldProofs=await proofs(page,held.payment.paymentId);
  expect(heldProofs.some(row=>row.score>=6000)).toBe(true);
  expect(deltas(held)).toEqual([["0",held.plan.amount],["0","0"]]);
  await expect(page.getByRole("heading",{name:"Compliance alert recorded"})).toBeVisible({timeout:60_000});
  await expect(page.getByRole("heading",{name:"Risk indicators observed"})).toBeVisible({timeout:60_000});
  await shot(page, "03-suspicious-light");
  await advance(page, 4);

  await page.getByRole("button",{name:"Load historical graph"}).click();
  const transfers=page.getByLabel("Inspect a transfer");
  await expect(transfers).toBeVisible();
  await expect(page.locator(".graph-canvas canvas").first()).toBeVisible();
  await transfers.selectOption(held.payment.paymentId);
  await expect(page.getByText("candidate reserved on",{exact:false})).toBeVisible();
  await transfers.selectOption({index:2});
  await expect(page.getByText("settled on",{exact:false})).toBeVisible();
  await page.getByRole("button",{name:"Zoom in"}).click();
  await page.getByRole("button",{name:"Reset graph view"}).click();
  await page.getByRole("button",{name:"Fit graph"}).click();
  await shot(page,"04-graph-light");
  await advance(page,5);

  await switchTo(page,1,"REVIEWER","Switch to Bank A reviewer",5);
  const first=await decide(page,"Approve","A");
  await expect(page.getByText("After the first approval, Fabric kept this payment on hold.",{exact:false})).toBeVisible();
  await expect(next(page)).toBeDisabled();
  const afterFirst=(await api(page,"/demo/runs/"+heldKey,1,"REVIEWER")).data;
  expect(afterFirst.payment.status).toBe("HOLD");
  expect(deltas(afterFirst)).toEqual([["0",held.plan.amount],["0","0"]]);
  const duplicateApproval=await api(page,"/payments/"+held.payment.paymentId+"/reviews",1,"REVIEWER",
    {decision:"APPROVE",reasonCode:"VERIFIED_PAYMENT"});
  expect(duplicateApproval.status).toBe(422);
  await expect(page.getByRole("button",{name:"Approve as Bank B",exact:true})).toHaveCount(0);
  await shot(page,"05-review-light");
  await switchTo(page,2,"REVIEWER","Switch to Bank B reviewer",5);
  const second=await decide(page,"Approve","B");
  const approved=await settledOrHeld(page,heldKey,"SETTLED",2,"REVIEWER");
  expect(approved.payment.settlement.transactionId).toBe(second);
  expect(deltas(approved)).toEqual([["-"+held.plan.amount,"0"],[held.plan.amount,"0"]]);
  await advance(page,6);

  await switchTo(page,1,"PAYMENT_OPERATOR","Switch to Bank A payment operator",6);
  const rejectedKey=await start(page,"Prepare rejection payment");
  const toReject=await settledOrHeld(page,rejectedKey,"HOLD");
  const rejectionProofs=await proofs(page,toReject.payment.paymentId);
  expect(rejectionProofs.some(row=>row.score>=6000)).toBe(true);
  await switchTo(page,1,"REVIEWER","Switch to Bank A reviewer",6);
  const rejection=await decide(page,"Reject","A");
  const rejected=await settledOrHeld(page,rejectedKey,"REJECTED",1,"REVIEWER");
  expect(deltas(rejected)).toEqual([["0","0"],["0","0"]]);
  expect(rejected.payment.rejection.transactionId).toBe(rejection);
  await expect(page.getByText("Rejected on Fabric.",{exact:false})).toBeVisible();
  await shot(page,"06-rejection-light");
  await advance(page,7);
  await page.getByRole("button",{name:"Verify report and modified copy"}).click();
  await expect(page.locator(".guide-proofs section").filter({hasText:"Original report"}).getByText("Verified",{exact:true})).toBeVisible();
  await expect(page.locator(".guide-proofs section").filter({hasText:"Modified copy"}).getByText("Mismatch",{exact:true})).toBeVisible();
  await expect(page.getByTitle(heldProofs[0].hash,{exact:true}).first()).toBeVisible();
  await page.getByLabel("Theme").selectOption("dark");
  await shot(page,"07-integrity-dark");
  await page.setViewportSize({width:390,height:844});
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(390);
  await shot(page,"11-mobile-integrity-dark");
  await page.setViewportSize({width:1440,height:1040});
  await advance(page,8);
  await expect(page.getByRole("cell",{name:"Graph-enhanced forest",exact:true})).toBeVisible();
  await page.getByRole("button",{name:"Finish demonstration"}).click();
  await expect(page.getByText("Demonstration complete.",{exact:true})).toBeVisible();
  await shot(page,"08-research-dark");

  await page.getByRole("link",{name:"Return to Advanced Dashboard"}).click();
  await expect(page.getByRole("navigation",{name:"Main navigation"})).toBeVisible();
  await page.getByRole("link",{name:"Guided Demo",exact:true}).click();
  await expect(heading(page,8)).toBeVisible();
  await page.getByRole("button",{name:"Restart demonstration"}).click();
  await page.getByRole("button",{name:"Start fresh"}).click();
  await expect(heading(page,1)).toBeVisible();
  await expect(next(page)).toBeDisabled();
  expect((await api(page,"/demo/runs/"+heldKey,1,"REVIEWER")).data.payment.status).toBe("SETTLED");
  expect((await api(page,"/demo/runs/"+heldKey,2,"PAYMENT_OPERATOR")).status).toBe(403);
  await mkdir(".phase5b",{recursive:true});
  await writeFile(".phase5b/guided-live.json",JSON.stringify({
    normal:{id:normal.payment.paymentId,amount:normal.plan.amount,reservation:normal.tx,settlement:normal.payment.settlement.transactionId,
      proofs:normalProofs,begin:normal.plan.before,end:normal.balances},
    review:{id:held.payment.paymentId,amount:held.plan.amount,reservation:held.tx,first,second,proofs:heldProofs,
      begin:held.plan.before,afterFirst:afterFirst.balances,end:approved.balances},
    rejection:{id:rejected.payment.paymentId,amount:rejected.plan.amount,reservation:rejected.tx,rejection,proofs:rejectionProofs,
      begin:rejected.plan.before,end:rejected.balances},
  },null,2)+"\n",{mode:0o600});
});

test("guided health fails closed on mobile, with light and dark layouts", async ({page}) => {
  await page.setViewportSize({width:390,height:844});
  await page.goto("/");
  await authenticate(page,2,"ACCOUNT_ADMIN");
  await expect(page.getByText("Bank B · Account administrator",{exact:true})).toBeVisible();
  await page.getByLabel("Theme").selectOption("light");
  await shot(page,"09-mobile-light");
  await page.route("**/api/demo/health", route=>route.fulfill({json:{
    express:true,postgres:true,fabric:true,indexer:true,worker:true,inference:false,
  }}),{times:1});
  await page.getByRole("button",{name:"Check System"}).click();
  await expect(page.getByText("The pinned risk model is unavailable.")).toBeVisible();
  await expect(next(page)).toBeDisabled();
  await page.getByLabel("Theme").selectOption("dark");
  await shot(page,"10-mobile-dark-unavailable");
  await page.route("**/api/demo/health", route=>route.abort(),{times:1});
  await page.getByRole("button",{name:"Check System"}).click();
  await expect(page.getByText("The API did not respond.",{exact:false})).toBeVisible();
  await expect(next(page)).toBeDisabled();
  await page.getByRole("button",{name:"Check System"}).click();
  await expect(next(page)).toBeEnabled();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(390);
  await advance(page,2);
  await expect(page.getByRole("button",{name:"Switch to Bank A payment operator"})).toBeVisible();
  await expect(page.getByRole("button",{name:"Initiate normal payment"})).toHaveCount(0);
});

test("baseline API roles cannot be changed through request headers or bodies", async ({page})=>{
  for(const bank of [1,2]) for(const role of ["ACCOUNT_ADMIN","PAYMENT_OPERATOR","RISK_ASSESSOR","REVIEWER"]) {
    const session=await api(page,"/session",bank,role);
    expect(session.status).toBe(200);
    expect(session.data.principal).toMatchObject({msp:"Org"+bank+"MSP",role:role.toLowerCase().replaceAll("_","-")});
  }
  const session=await api(page,"/session",2,"PAYMENT_OPERATOR",null,null,{"X-Org":"Org1MSP","X-Role":"reviewer"});
  expect(session.status).toBe(200);
  expect(session.data.principal).toMatchObject({msp:"Org2MSP",role:"payment-operator"});
  const fixture="syn-guide-denied-"+randomUUID();
  for (const [path,bank,role,body] of [
    ["/accounts",1,"PAYMENT_OPERATOR",{accountId:fixture,openingBalancePaise:"10"}],
    ["/accounts",2,"REVIEWER",{accountId:fixture,openingBalancePaise:"10"}],
    ["/payments",1,"ACCOUNT_ADMIN",{paymentId:fixture,senderAccountId:fixture,receiverAccountId:fixture,amountPaise:"1"}],
    ["/payments/"+fixture+"/assessments",1,"PAYMENT_OPERATOR",{score:1}],
    ["/payments/"+fixture+"/reviews",1,"RISK_ASSESSOR",{decision:"APPROVE",reasonCode:"VERIFIED_PAYMENT"}],
    ["/payments/"+fixture+"/reviews",2,"PAYMENT_OPERATOR",{decision:"APPROVE",reasonCode:"VERIFIED_PAYMENT"}],
    ["/demo/scenarios",2,"PAYMENT_OPERATOR",{scenario:"normal"}],
  ]) expect((await api(page,path,bank,role,body)).status).toBe(403);
  expect((await api(page,"/accounts",1,"ACCOUNT_ADMIN",{accountId:fixture,openingBalancePaise:"10",ownerMSP:"Org2MSP"})).status).toBe(400);
});
