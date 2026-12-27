import { test,expect } from "@playwright/test";
import { mkdir,writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";

const notes=[];
const shotDir="docs/screenshots";
const key=(org,role)=>"LS_TOKEN_ORG"+org+"_"+role.toUpperCase().replaceAll("-","_");
function token(org,role){
  const value=process.env[key(org,role)];
  if(!value) throw new Error("Load local demo credentials before running browser tests.");
  return value;
}
async function login(page,org,role,route="/overview"){
  await page.goto("/#"+route);
  await page.getByLabel("Demo access token").fill(token(org,role));
  await page.getByRole("button",{name:"Sign in",exact:true}).click();
  await expect(page.getByRole("navigation",{name:"Main navigation"})).toBeVisible();
}
async function go(page,route,heading){
  await page.evaluate(value=>{window.location.hash=value;},route);
  if(heading) await expect(page.getByRole("heading",{name:heading,exact:true})).toBeVisible();
}
async function api(page,org,role,path,data){
  const response=await page.request.fetch("/api"+path,{method:data?"POST":"GET",data,
    headers:{Authorization:"Bearer "+token(org,role),...(data?{"Idempotency-Key":randomUUID()}: {})}});
  return {status:response.status(),body:await response.json()};
}
async function prepare(page,title){
  await go(page,"/demo","Live Demo");
  const section=page.getByRole("heading",{name:title}).locator("..").locator("..");
  const button=section.getByRole("button",{name:"Prepare scenario"});
  await expect(button).toBeEnabled({timeout:35000});
  const response=page.waitForResponse(r=>r.url().endsWith("/api/demo/scenarios")&&r.request().method()==="POST",{timeout:115000});
  await button.click();
  const received=await response;
  const value=await received.json();
  expect(received.status(),value.error?.message).toBe(201);
  await expect(page.getByRole("heading",{name:"Live scenario progress"})).toBeVisible();
  return value;
}
const reserve=(value)=>[value.before[0][0],value.amount,value.before[1][0],"0"];
const settled=(value)=>[(BigInt(value.before[0][0])-BigInt(value.amount)).toString(),"0",
  (BigInt(value.before[1][0])+BigInt(value.amount)).toString(),"0"];
async function balances(page,value){
  const a=await api(page,1,"reviewer","/accounts/"+value.a);
  const b=await api(page,2,"reviewer","/accounts/"+value.b);
  return [a.body.balancePaise,a.body.reservedPaise,b.body.balancePaise,b.body.reservedPaise];
}
async function verifyTwo(page,value,terminal){
  await go(page,"/payments/"+value.id,"Payment details");
  await expect(page.locator(".page-status")).toHaveText(terminal,{timeout:65000});
  await expect(page.getByRole("button",{name:"Verify report",exact:true})).toHaveCount(2,{timeout:45000});
  const notes=await api(page,1,"reviewer","/payments/"+value.id+"/risk-reports");
  expect(notes.body.items.map(item=>item.verification)).toEqual(["VERIFIED","VERIFIED"]);
  await expect(page.getByRole("meter",{name:"Model risk score"}).first())
    .toHaveAttribute("aria-valuenow",String(notes.body.items[0].report.score/100));
  expect(notes.body.items.map(item=>item.report.score)[0]).toBe(notes.body.items[1].report.score);
  expect(notes.body.items.every(item=>item.featureValues?.amount_paise===Number(value.amount))).toBeTruthy();
  return notes.body.items.map(item=>({bank:item.msp,score:item.report.score,hash:item.onChainReportHash,transactionId:item.assessmentTransactionId}));
}
async function decide(page,which,reason){
  await page.getByRole("button",{name:which,exact:true}).click();
  await page.getByLabel("Reason code").selectOption(reason);
  const response=page.waitForResponse(r=>r.url().endsWith("/reviews")&&r.request().method()==="POST",{timeout:50000});
  await page.getByRole("button",{name:"Confirm "+which.toLowerCase(),exact:true}).click();
  const result=await response;
  expect(result.status()).toBe(201);
  const body=await result.json();expect(body.outcome).toBe("VALID");
  return body.transactionId;
}
function screenshot(page,name){return page.screenshot({path:shotDir+"/"+name+".png",fullPage:true,animations:"disabled"});}

test("live browser login, role enforcement and synthetic account form",async({page})=>{
  await page.goto("/");
  await page.getByLabel("Demo access token").fill("0".repeat(64));
  await page.getByRole("button",{name:"Sign in",exact:true}).click();
  await expect(page.getByRole("alert")).toContainText("Valid demo credentials");
  await login(page,1,"account-admin","/accounts");
  await expect(page.getByRole("link",{name:"Review Queue"})).toHaveCount(0);
  await go(page,"/review","Access restricted");
  await go(page,"/accounts","Accounts");
  const accountId="syn-browser-"+randomUUID();
  await page.getByRole("button",{name:"Create account"}).click();
  await page.getByLabel("Synthetic account ID").fill(accountId);
  await page.getByLabel("Opening balance in INR").fill("123.45");
  const response=page.waitForResponse(r=>r.url().endsWith("/api/accounts")&&r.request().method()==="POST");
  await page.getByRole("button",{name:"Create on Fabric"}).click();
  const result=await response;
  expect(result.status()).toBe(201);
  await expect(page.getByText(/Fabric validated|Fabric committed/)).toBeVisible();
  await go(page,"/accounts/"+accountId,"Account detail");
  await expect(page.getByText("₹123.45",{exact:true}).first()).toBeVisible({timeout:30000});
  const denied=await api(page,1,"account-admin","/payments",{paymentId:"syn-ml-forbidden",senderAccountId:accountId,receiverAccountId:"syn-forbidden",amountPaise:"1",assessmentMode:"ml"});
  expect(denied.status).toBe(403);
  const privateFile=await page.request.get("/@fs/home/anmol/projects/LedgerShield/.env.phase3");
  expect(privateFile.status()).toBe(403);
  await page.getByRole("button",{name:"Sign out"}).click();
  await expect(page.getByRole("heading",{name:"Sign in"})).toBeVisible();
});

test("live model settlement, dual approval, rejection, graph and proof",async({browser,page})=>{
  await mkdir(shotDir,{recursive:true});
  const a=await browser.newPage({viewport:{width:1440,height:1040}}),b=await browser.newPage({viewport:{width:1440,height:1040}});
  await Promise.all([login(page,1,"payment-operator"),login(a,1,"reviewer"),login(b,2,"reviewer")]);
  await expect(a.getByRole("heading",{name:"Transaction activity"})).toBeVisible();
  await expect(a.getByRole("link",{name:"Review Queue"})).toBeVisible();
  await screenshot(a,"overview");
  const normal=await prepare(page,"Normal ML-scored payment");
  const normalAssessments=await verifyTwo(page,normal,"Settled");
  await expect.poll(()=>balances(a,normal)).toEqual(settled(normal));
  await page.getByRole("button",{name:"Verify report",exact:true}).first().click();
  await expect(page.getByText("Original report · VERIFIED")).toBeVisible();
  await page.getByRole("button",{name:"Test modified copy"}).first().click();
  await expect(page.getByText("Modified copy · MISMATCH")).toBeVisible();
  notes.push({scenario:"normal",payment:normal.id,reservation:normal.tx,assessments:normalAssessments,balances:await balances(a,normal)});
  await screenshot(page,"payment-detail");
  await go(page,"/graph/"+normal.id,"Money Flow Explorer");
  await expect(page.locator(".graph-canvas canvas").first()).toBeVisible();
  await page.getByRole("button",{name:"Zoom in"}).click();
  await page.getByRole("button",{name:"Fit graph"}).click();
  await page.getByText("Accessible transfer list").click();
  await page.locator(".edge-list button").first().click();
  await expect(page.getByRole("link",{name:"Open payment"})).toBeVisible();
  await page.getByText("Accessible transfer list").click();
  await screenshot(page,"money-flow");

  const hold=await prepare(page,"Suspicious payment review");
  await go(a,"/review","Review queue");
  await expect(a.locator("a[href='#/payments/"+hold.id+"']")).toBeVisible({timeout:60000});
  await screenshot(a,"review-queue");
  const held=await verifyTwo(a,hold,"On hold");
  await screenshot(a,"review-portal");
  await expect.poll(()=>balances(a,hold)).toEqual(reserve(hold));
  const first=await decide(a,"Approve","VERIFIED_PAYMENT");
  await expect(a.getByText("First bank approved.",{exact:false})).toBeVisible({timeout:25000});
  await expect(a.locator(".page-status")).toHaveText("On hold");
  await expect.poll(()=>balances(a,hold)).toEqual(reserve(hold));
  await expect(a.getByRole("button",{name:"Approve",exact:true})).toHaveCount(0);
  const deny=await api(page,1,"payment-operator","/payments/"+hold.id+"/reviews",{decision:"APPROVE",reasonCode:"VERIFIED_PAYMENT"});
  expect(deny.status).toBe(403);
  await go(b,"/payments/"+hold.id,"Payment details");
  const second=await decide(b,"Approve","VERIFIED_PAYMENT");
  await expect(b.locator(".page-status")).toHaveText("Settled",{timeout:25000});
  await expect.poll(()=>balances(b,hold)).toEqual(settled(hold));
  notes.push({scenario:"dual-approved",payment:hold.id,reservation:hold.tx,assessments:held,first,second,balances:await balances(b,hold)});

  const rejection=await prepare(page,"Suspicious payment rejection");
  const rejectedScores=await verifyTwo(b,rejection,"On hold");
  await go(a,"/alerts","Fraud alerts");
  await a.getByLabel("Search ID").fill(rejection.id);
  await a.locator("tbody button").first().click();
  await expect(a.getByRole("heading",{name:"Alert evidence"})).toBeVisible();
  await screenshot(a,"fraud-alerts");
  const reject=await decide(b,"Reject","SUSPECTED_FRAUD");
  await expect(b.locator(".page-status")).toHaveText("Rejected",{timeout:25000});
  await expect.poll(()=>balances(b,rejection)).toEqual([rejection.before[0][0],"0",rejection.before[1][0],"0"]);
  await expect(b.getByRole("button",{name:"Reject",exact:true})).toHaveCount(0);
  notes.push({scenario:"rejected",payment:rejection.id,reservation:rejection.tx,assessments:rejectedScores,reject,balances:await balances(b,rejection)});

  await go(page,"/payments/new","New payment");
  await page.getByLabel("Sender account").fill(normal.a);
  await page.getByLabel("Receiver account",{exact:false}).fill(normal.b);
  await page.getByLabel("Amount in INR").fill("1.001");
  await page.getByRole("button",{name:"Review payment"}).click();
  await expect(page.getByRole("alert")).toContainText("two decimal places");
  await page.getByLabel("Amount in INR").fill("200.00");
  await expect(page.getByText("Bank A available balance")).toBeVisible();
  await page.getByRole("button",{name:"Review payment"}).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  const payCommit=page.waitForResponse(r=>r.url().endsWith("/api/payments")&&r.request().method()==="POST");
  await page.getByRole("button",{name:"Reserve payment",exact:true}).click();
  const formResult=await payCommit;
  expect(formResult.status()).toBe(201);
  const tx=await formResult.json();
  expect(tx.outcome).toBe("VALID");
  await expect(page.getByRole("heading",{name:"Payment details"})).toBeVisible();
  notes.push({scenario:"payment-form",reservation:tx.transactionId,payment:page.url().split("/").at(-1)});
  await mkdir(".phase5",{recursive:true});
  await writeFile(".phase5/live-outcomes.json",JSON.stringify(notes,null,2)+"\n",{mode:0o600});

  await go(a,"/ledger","Ledger Explorer");
  await expect(a.getByText("1.1.0 · seq 2")).toBeVisible();
  await expect(a.locator("tbody tr").first()).toBeVisible();
  await screenshot(a,"ledger-explorer");
  await go(a,"/analytics","ML Analytics");
  await expect(a.getByText("Graph model missed 407 of 631",{exact:false})).toBeVisible();
  await expect(a.getByRole("img",{name:"ROC curves"})).toBeVisible();
  await screenshot(a,"ml-analytics");
  await go(a,"/health","System Health");
  await expect(a.getByText("1.1.0 · sequence 2")).toBeVisible();
  await expect(a.getByText("Pinned model loaded")).toBeVisible();
  await screenshot(a,"system-health");
  await a.close();await b.close();
});

test("controlled browser errors, empty states, cancellation and responsive themes",async({page})=>{
  await login(page,1,"reviewer");
  await page.setViewportSize({width:900,height:1060});
  await page.getByLabel("Theme").selectOption("dark");
  await expect(page.locator("html")).toHaveAttribute("data-theme","dark");
  await expect(page.getByRole("heading",{name:"Overview"})).toBeVisible();
  await page.screenshot({path:".phase5/tablet-dark.png",fullPage:true});
  await page.setViewportSize({width:390,height:844});
  await page.getByRole("button",{name:"Open navigation"}).click();
  await page.getByRole("link",{name:"Payments",exact:true}).click();
  await page.getByLabel("Search payment or account").fill("syn-browser-no-such-record");
  await expect(page.getByText("No authorized payments match the selected filters.")).toBeVisible();
  await page.screenshot({path:".phase5/mobile-dark.png",fullPage:true});
  expect(await page.evaluate(()=>document.documentElement.scrollWidth <= window.innerWidth)).toBeTruthy();
  await page.route("**/api/system/dependencies",route=>route.fulfill({status:503,json:{error:{code:"SERVICE_UNAVAILABLE",message:"System information unavailable for this check."}}}));
  await go(page,"/health","System Health");
  await expect(page.getByRole("alert")).toContainText("Some service observations are unavailable");
  await expect(page.getByText("Model unavailable",{exact:true})).toBeVisible();
  await page.unroute("**/api/system/dependencies");
  await page.getByRole("button",{name:"Refresh checks"}).click();
  await expect(page.getByText("Pinned model loaded")).toBeVisible();
  await page.getByLabel("Theme").selectOption("light");
  await expect(page.locator("html")).toHaveAttribute("data-theme","light");
  await page.keyboard.press("Tab");
  expect(await page.evaluate(()=>document.activeElement instanceof HTMLButtonElement || document.activeElement instanceof HTMLAnchorElement || document.activeElement instanceof HTMLSelectElement)).toBeTruthy();
  await page.screenshot({path:".phase5/mobile-light.png",fullPage:true});
});
