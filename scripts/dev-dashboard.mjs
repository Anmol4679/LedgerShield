import { spawn } from "node:child_process";

const frontend = "http://127.0.0.1:5173";
const backend = "http://127.0.0.1:3001";
const ml = "http://127.0.0.1:8000";
for (const [name,url] of [["Express",backend],["FastAPI",ml]]) {
  const response = await fetch(url+"/health",{signal:AbortSignal.timeout(1800)}).catch(()=>null);
  console.log(name + (response?.ok ? " is available" : " is unavailable") + " at " + url);
}
console.log("Start or verify PostgreSQL, Fabric, the indexer, and the worker using docs/development-setup.md.");
const existing = await fetch(frontend,{signal:AbortSignal.timeout(1000)}).catch(()=>null);
if(existing?.ok && (await existing.text()).includes("<title>LedgerShield</title>")) console.log("Frontend is responding at "+frontend);
else if(existing) {
  console.error("Port 5173 is already in use. Stop the existing listener before starting LedgerShield.");
  process.exitCode=1;
}
else {
  const child=spawn("npm",["run","dev:frontend"],{stdio:"inherit"});
  process.once("SIGINT",()=>child.kill("SIGINT"));
  process.once("SIGTERM",()=>child.kill("SIGTERM"));
  child.once("exit",code=>{process.exitCode=code??0;});
}
