import { useState } from "react";
import { ArrowRight, Fingerprint, ShieldAlert, ShieldCheck, TrendingUp } from "lucide-react";
import { useApi,useRead } from "./api";
import { z } from "zod";
import { org,demoResult,payment,report,list } from "./contracts";
import type { DemoResult } from "./contracts";
import { demoStatus } from "./audit";
import { rupees } from "./format";
import { CopyId,Data,Notice,Panel,Pill } from "./ui";

const scenarios=[
  {key:"normal",title:"Normal ML-scored payment",description:"Prepare merchant payment history and reserve a model-scored transfer.",icon:TrendingUp},
  {key:"review",title:"Suspicious payment review",description:"Prepare directed-chain history and review any resulting Fabric hold with both banks.",icon:ShieldAlert},
  {key:"rejection",title:"Suspicious payment rejection",description:"Prepare a separate model-scored payment for an authenticated rejection if held.",icon:ShieldCheck},
] as const;
export function LiveDemo(){
  const api=useApi();
  const availability=useRead("/demo/status",demoStatus,{poll:8000});
  const [current,setCurrent]=useState<DemoResult|null>(null),[active,setActive]=useState(""),[error,setError]=useState("");
  const paymentQuery=useRead("/payments/"+current?.id,payment,{enabled:!!current,poll:5000});
  const reports=useRead("/payments/"+current?.id+"/risk-reports",list(report),{enabled:!!paymentQuery.data,poll:8000});
  const balance=useRead("/demo/scenarios/"+current?.id+"/balances",list(z.object({bank:org,settledPaise:z.string().regex(/^\d+$/),
    reservedPaise:z.string().regex(/^\d+$/)})),{enabled:!!current,poll:6000});
  const [integrityId,setIntegrityId]=useState("");
  async function run(scenario:string){
    setActive(scenario);setCurrent(null);setError("");
    try{setCurrent(await api("/demo/scenarios",demoResult,{body:{scenario}}));}
    catch(e){setError(e instanceof Error?e.message:"Demo preparation failed.");}
    finally{setActive("");void availability.refetch();}
  }
  return <><div className="page-intro"><div><h1>Live Demo</h1><p>Synthetic research scenarios using the local model and live Fabric transactions.</p></div></div>
    <Data loading={availability.isPending} error={availability.error} retry={availability.refetch}>
      {availability.data&&!availability.data.enabled&&<Notice kind="warn">Browser demo preparation is disabled. Ask the operator to enable the local demo and sign in as the Bank A payment operator.</Notice>}
      <div className="demo-grid">{scenarios.map(s=><Panel title={s.title} key={s.key} actions={<s.icon size={21}/>}>
        <div className="panel-pad"><p>{s.description}</p><button className="primary" disabled={!!active||!availability.data?.enabled||availability.data.busy||!!availability.data.cooldownSeconds}
          onClick={()=>void run(s.key)}>{active===s.key?"Preparing committed history…":"Prepare scenario"} <ArrowRight size={16}/></button></div>
      </Panel>)}</div>
      {active&&<Notice>Creating separately labeled bootstrap history and validating the real Fabric reservation. This may take up to a minute.</Notice>}
      {availability.data?.cooldownSeconds? <p className="meta">Next fixture available in about {availability.data.cooldownSeconds} seconds.</p>:null}
    </Data>
    {error&&<Notice kind="error">{error}</Notice>}
    {current&&<Panel title="Live scenario progress" actions={<a className="button primary" href={"#/payments/"+current.id}>Open payment <ArrowRight size={16}/></a>}>
      <div className="panel-pad"><div className="kv"><span>Payment</span><code>{current.id}</code></div>
        <div className="kv"><span>Validated reservation</span><CopyId value={current.tx}/></div>
        <div className="kv"><span>Amount</span><strong>{rupees(current.amount)}</strong></div>
        <div className="kv"><span>Indexed payment state</span>{paymentQuery.data?<Pill value={paymentQuery.data.status}/>:<span>Awaiting indexing</span>}</div>
        {!current.matchedPreflight&&<Notice kind="warn">The preflight model did not select the expected risk band. Follow the actual committed decision.</Notice>}
        {(["Org1MSP","Org2MSP"] as const).map((msp,i)=>{
          const entry=balance.data?.items.find(item=>item.bank===msp);
          return <div className="kv" key={msp}><span>{i===0?"Bank A":"Bank B"} settled before / latest</span>
            <strong>{rupees(current.before[i][0])} / {entry?rupees(entry.settledPaise):"Awaiting projection"}</strong>
            {entry&&<small>Reserved {rupees(entry.reservedPaise)}</small>}</div>;
        })}
        {balance.error&&<Notice kind="error">{balance.error.message}</Notice>}
        {reports.data?.items.map(r=><div className="kv" key={r.msp}><span>{r.msp==="Org1MSP"?"Bank A":"Bank B"} · {r.report?.score??"Pending"}</span>
          <Pill value={r.verification}/>{r.onChainReportHash&&<CopyId value={r.onChainReportHash}/>}</div>)}
        <details><summary>Synthetic bootstrap transfers</summary><ul>{current.bootstrapPayments.map(p=><li key={p}><a href={"#/payments/"+p}>{p}</a></li>)}</ul></details>
      </div>
    </Panel>}
    <Panel title="Report integrity demonstration" actions={<Fingerprint size={20}/>}>
      <form className="panel-pad inline-form" onSubmit={e=>{e.preventDefault();window.location.hash="/payments/"+encodeURIComponent(integrityId.trim());}}>
        <label>Model-scored payment ID<input placeholder={current?.id??"syn-ml-…"} value={integrityId} onChange={e=>setIntegrityId(e.target.value)} required/></label>
        <button>Open report checks <ArrowRight size={16}/></button>
      </form>
      <p className="panel-pad meta">The payment details screen verifies the original report and lets you hash a modified temporary copy.</p>
    </Panel>
  </>;
}
