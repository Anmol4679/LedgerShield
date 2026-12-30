import { test,expect } from "@playwright/test";
import { mkdir,readFile } from "node:fs/promises";

test("responsive layout and live evidence at desktop, tablet and phone widths",async({page})=>{
  const runs=JSON.parse(await readFile(".phase5/live-outcomes.json","utf8"));
  const normal=runs.find(run=>run.scenario==="normal").payment;
  const screens=[
    ["/overview","Overview","overview"],
    ["/accounts","Accounts","accounts"],
    ["/payments","Payments","payments"],
    ["/payments/"+normal,"Payment details","payment-detail"],
    ["/graph/"+normal,"Money Flow Explorer","money-flow"],
    ["/alerts","Fraud alerts","fraud-alerts"],
    ["/review","Review queue","review-queue"],
    ["/ledger","Ledger Explorer","ledger-explorer"],
    ["/analytics","ML Analytics","ml-analytics"],
    ["/health","System Health","system-health"],
  ];
  await mkdir(".phase5/visual",{recursive:true});
  await page.goto("/#/overview");
  await page.getByLabel("Demo access token").fill(process.env.LS_TOKEN_ORG1_REVIEWER);
  await page.getByRole("button",{name:"Sign in",exact:true}).click();
  await expect(page.getByRole("heading",{name:"Overview",exact:true})).toBeVisible();
  for(const {width,height,theme,name} of [
    {width:1440,height:980,theme:"light",name:"desktop"},
    {width:900,height:1060,theme:"dark",name:"tablet"},
    {width:390,height:844,theme:"light",name:"phone"},
  ]){
    await page.setViewportSize({width,height});
    await page.getByLabel("Theme").selectOption(theme);
    for(const [path,title,file] of screens)await test.step(name+" "+file,async()=>{
      await page.evaluate(value=>{window.location.hash=value;},path);
      await expect(page.getByRole("heading",{name:title,exact:true})).toBeVisible();
      await expect(page.locator("main .skeleton")).toHaveCount(0);
      await expect(page.locator("main [role=alert]")).toHaveCount(0);
      expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBeTruthy();
      if(file==="money-flow"){
        await expect(page.locator(".graph-canvas canvas").first()).toBeVisible();
        await page.getByRole("button",{name:"Fit graph"}).click();
      }
      await page.screenshot({path:".phase5/visual/"+name+"-"+file+".png",animations:"disabled"});
    });
  }
});
