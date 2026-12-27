import { useState } from "react";
import { ArrowLeft, ArrowRight, Check, Clock3, Fingerprint, Network } from "lucide-react";
import { useAuth,useRead,ApiError } from "./api";
import { account,assessment,event,list,page,payment,report,review } from "./contracts";
import type { Org,Payment,Report } from "./contracts";
import { bank,canReview,date,label,rupees } from "./format";
import { CopyId,Data,Empty,Modal,Notice,Panel,Pill,Table } from "./ui";
import { useWrite } from "./operations";

const banks:Org[]=["Org1MSP","Org2MSP"];
export function Gauge({score}:{score:number}){
  return <div className="gauge"><div className="gauge-value"><strong>{(score/100).toFixed(2)}</strong><span>/ 100</span><small>{score.toLocaleString("en-IN")} / 10,000</small></div>
    <div className="gauge-track" role="meter" aria-label="Model risk score" aria-valuemin={0} aria-valuemax={100} aria-valuenow={score/100}>
      <span className={score>=6000?"high":""} style={{width:score/100+"%"}}/><i title="Operational threshold at 60 out of 100"/></div>
    <div className="gauge-label"><span>0</span><span>60 threshold</span><span>100</span></div>
  </div>;
}
async function hashCanonical(value:string){
  const digest=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest),n=>n.toString(16).padStart(2,"0")).join("");
}
function Verification({value}:{value:Report}){
  const [result,setResult]=useState<{hash:string;match:boolean;copy:boolean}|null>(null);
  const [error,setError]=useState("");
  const original=value.canonical,onChain=value.onChainReportHash;
  async function check(copy:boolean){
    if(!original||!onChain)return;
    try{
      let text=original;
      if(copy){const changed=JSON.parse(original);changed[3]=(Number(changed[3])+1)%10001;text=JSON.stringify(changed);}
      const hash=await hashCanonical(text);
      setResult({hash,match:hash===onChain&&(copy||value.verification==="VERIFIED"),copy});setError("");
    }catch{setError("The canonical report could not be verified.");}
  }
  return <div className="verification">
    <div className="kv"><span>Report integrity</span><Pill value={value.verification}/></div>
    {onChain&&<div className="kv"><span>Fabric report hash</span><CopyId value={onChain}/></div>}
    {original&&onChain&&<><div className="actions"><button onClick={()=>void check(false)}><Fingerprint size={16}/> Verify report</button>
      <button onClick={()=>void check(true)}>Test modified copy</button></div>
      <details><summary>Canonical report</summary><pre>{original}</pre></details></>}
    {result&&<Notice kind={result.match?"success":"error"}>{result.copy?"Modified copy":"Original report"} · {result.match?"VERIFIED":"MISMATCH"} <CopyId value={result.hash}/></Notice>}
    {error&&<Notice kind="error">{error}</Notice>}
  </div>;
}
function ReviewAction({payment:target,hasDecision}:{payment:Payment;hasDecision:boolean}){
  const {session}=useAuth(),[selected,setSelected]=useState<"APPROVE"|"REJECT"|null>(null);
  const [reason,setReason]=useState("");
  const op=useWrite();
  const permitted=canReview(session!.principal.role,target.status,hasDecision);
  return <>{op.message}{permitted&&<div className="actions"><button className="primary" disabled={op.busy||op.unresolved} onClick={()=>{setSelected("APPROVE");setReason("");}}>Approve</button>
    <button className="danger" disabled={op.busy||op.unresolved} onClick={()=>{setSelected("REJECT");setReason("");}}>Reject</button></div>}
    {selected&&<Modal title={selected==="APPROVE"?"Confirm approval":"Confirm rejection"} close={()=>!op.busy&&setSelected(null)}>
      <form className="dialog-form" onSubmit={async e=>{
        e.preventDefault();
        const r=await op.execute({key:crypto.randomUUID(),path:"/payments/"+target.paymentId+"/reviews",body:{decision:selected,reasonCode:reason}});
        if(r?.outcome==="VALID")setSelected(null);
      }}><p>{bank(session!.principal.msp)} · {rupees(target.amountPaise)} currently held</p>
      <label>Reason code<select value={reason} onChange={e=>setReason(e.target.value)} required><option value="">Select a reason</option>
        {(selected==="APPROVE"?["VERIFIED_PAYMENT","FALSE_POSITIVE"]:["SUSPECTED_FRAUD","POLICY_VIOLATION"]).map(v=><option value={v} key={v}>{label(v)}</option>)}</select></label>
      {op.message}<div className="actions"><button type="button" disabled={op.busy} onClick={()=>setSelected(null)}>Cancel</button>
        <button className={selected==="APPROVE"?"primary":"danger"} disabled={op.busy||op.unresolved||!permitted}>{op.busy?"Waiting for Fabric…":"Confirm "+selected.toLowerCase()}</button></div>
      </form></Modal>}
  </>;
}
export function PaymentDetail({id}:{id:string}){
  const {session}=useAuth();
  const root="/payments/"+id;
  const record=useRead(root,payment,{poll:4500});
  const p=record.data;
  const live=!p||p.status==="AWAITING_ASSESSMENTS"||p.status==="HOLD";
  const assessments=useRead(root+"/assessments",list(assessment),{enabled:!!p,poll:live?5000:30000});
  const reports=useRead(root+"/risk-reports",list(report),{enabled:!!p,poll:live?7500:30000});
  const reviews=useRead(root+"/reviews",list(review),{enabled:!!p,poll:live?5000:30000});
  const history=useRead(root+"/history",page(event),{enabled:!!p,poll:live?6000:30000});
  const msp=session!.principal.msp;
  const ownId=p?(p.senderMSP===msp?p.senderAccountId:p.receiverAccountId):"";
  const balance=useRead("/accounts/"+ownId,account,{enabled:!!ownId,poll:8000});
  const current=reviews.data?.items??[];
  const recorded=assessments.data?.items??[];
  return <><div className="page-intro"><div><a className="link back-link" href="#/payments"><ArrowLeft size={16}/> Payments</a>
    <h1>Payment details</h1><p className="break">{id}</p></div>{p&&<span className="page-status"><Pill value={p.status}/></span>}</div>
    {!p&&record.error instanceof ApiError&&record.error.status===404&&<Notice kind="warn">This payment is not indexed or is outside your bank’s view. Reconcile the original request if submission is uncertain.</Notice>}
    <Data loading={record.isPending} error={record.error} retry={record.refetch}>{p&&<>
      <Panel title="Reservation" actions={<a className="button" href={"#/graph/"+id}><Network size={16}/> Historical graph</a>}>
        <div className="payment-facts"><div><span>Amount</span><strong>{rupees(p.amountPaise)}</strong></div>
          <div><span>Sender · {bank(p.senderMSP)}</span><code>{p.senderAccountId}</code></div><ArrowRight className="flow-arrow" size={20}/>
          <div><span>Receiver · {bank(p.receiverMSP)}</span><code>{p.receiverAccountId}</code></div></div>
        <div className="panel-pad facts-meta"><span>Validated reservation</span><CopyId value={p.creationTransactionId}/>
          <span>{date(p.createdAt)}</span><span>{p.assessmentPolicyVersion??"Legacy policy"}</span>
          <span>{live?"Reserved "+rupees(p.amountPaise):"Reservation closed"}</span></div>
      </Panel>
      <div className="steps" aria-label="Indexed payment lifecycle">
        {[["Reservation","Valid commit indexed",true],
          ["Bank A assessment",recorded.find(x=>x.assessorMSP==="Org1MSP")?"Recorded":"Awaiting attestation",recorded.some(x=>x.assessorMSP==="Org1MSP")],
          ["Bank B assessment",recorded.find(x=>x.assessorMSP==="Org2MSP")?"Recorded":"Awaiting attestation",recorded.some(x=>x.assessorMSP==="Org2MSP")],
          ["Fabric decision",label(p.status),p.status!=="AWAITING_ASSESSMENTS"]].map(([title,desc,done])=>
          <div className={done?"step done":"step"} key={String(title)}>{done?<Check size={16}/>:<Clock3 size={16}/>}<div><strong>{title}</strong><small>{desc}</small></div></div>)}</div>
      <div className="split even"><Panel title="Bank assessments" actions={<span className="muted">Policy threshold 60 / 100</span>}>
        <Data loading={assessments.isPending} error={assessments.error} retry={assessments.refetch}>
          <div className="risk-banks">{banks.map(m=>{
            const a=recorded.find(x=>x.assessorMSP===m),r=reports.data?.items.find(x=>x.msp===m);
            return <article className="risk-bank" key={m}><h3>{bank(m)}</h3>
              {a?<><Gauge score={a.score}/><div className="kv"><span>Model</span><code>{a.modelVersion}</code></div>
                <div className="kv"><span>Model digest</span><CopyId value={a.modelDigest}/></div>
                <div className="kv"><span>Attestation</span><CopyId value={a.transactionId}/></div></>:<p className="muted">{r?.errorCode?label(r.errorCode):"Awaiting committed assessment."}</p>}
              {r?.report&&<><div className="kv"><span>Feature schema</span><code>{r.report.featureSchemaVersion}</code></div>
                <div className="kv"><span>Reservation cutoff</span><strong>Block {r.report.cutoff.blockNumber} · Tx {r.report.cutoff.transactionPosition}</strong></div></>}
              {r?.observedIndicators?.length?<ul className="indicators">{r.observedIndicators.map(x=><li key={x}>{x}</li>)}</ul>:null}
              {r?.featureValues&&r.verification==="VERIFIED"&&<details className="feature-values"><summary>Observed feature values</summary>
                <dl>{Object.entries(r.featureValues).map(([name,value])=><div className="kv" key={name}><dt>{name.replaceAll("_"," ")}</dt><dd>{Number.isInteger(value)?value.toLocaleString("en-IN"):value.toFixed(3)}</dd></div>)}</dl>
              </details>}
              {r?.predictionMs!==undefined&&<p className="meta">Features {r.featureMs?.toFixed(2)} ms · prediction {r.predictionMs.toFixed(2)} ms · inference {r.inferenceMs?.toFixed(2)} ms</p>}
              {r?<Verification value={r}/>:a&&<div className="kv"><span>Off-chain report</span><Pill value="UNAVAILABLE"/></div>}
            </article>;
          })}</div>
        </Data>
        {reports.error&&<Notice kind="error">{reports.error.message} <button className="link" onClick={()=>void reports.refetch()}>Retry reports</button></Notice>}
        <p className="panel-pad meta">The banks share a model and history. Observed indicators describe context. Scores come from a synthetic research model.</p>
      </Panel>
      <div className="stack"><Panel title="Dual-bank review">
        <Data loading={reviews.isPending} error={reviews.error} retry={reviews.refetch}><div className="panel-pad">
          {banks.map(m=>{const v=current.find(x=>x.reviewerMSP===m);return <div className="review-row" key={m}><strong>{bank(m)}</strong>{v?
            <div><Pill value={v.decision}/> <small>{label(v.reasonCode)} · {date(v.timestamp)}</small><CopyId value={v.transactionId}/></div>:<span className="muted">No decision recorded</span>}</div>;})}
          {p.status==="HOLD"&&<Notice kind="warn">{current.length?"First bank approved. Funds remain reserved while the other bank reviews.":"Held for compliance review. Two approvals are required for settlement."}</Notice>}
          {p.settlement&&<Notice kind="success">Validated settlement · {label(p.settlement.method)} <CopyId value={p.settlement.transactionId}/></Notice>}
          {p.rejection&&<Notice kind="info">Rejection validated. Reservation released. <CopyId value={p.rejection.transactionId}/></Notice>}
          <ReviewAction payment={p} hasDecision={current.some(x=>x.reviewerMSP===msp)}/>
        </div></Data>
      </Panel><Panel title={bank(msp)+" account balance"}><Data loading={balance.isPending} error={balance.error} retry={balance.refetch}>
        <div className="panel-pad">{balance.data&&<>
          <div className="kv"><span>Settled</span><strong>{rupees(balance.data.balancePaise)}</strong></div>
          <div className="kv"><span>Reserved</span><strong>{rupees(balance.data.reservedPaise)}</strong></div>
          <div className="kv"><span>Available</span><strong>{rupees(balance.data.availableBalancePaise)}</strong></div>
          <a className="link" href={"#/accounts/"+ownId}>View account <ArrowRight size={14}/></a></>}</div>
      </Data></Panel></div></div>
      <Panel title="Committed lifecycle" actions={<a className="link" href={"#/ledger?q="+id}>Ledger explorer <ArrowRight size={14}/></a>}>
        <Data loading={history.isPending} error={history.error} retry={history.refetch}>
          {history.data?.items.length?<Table columns={["Committed event","Block","Position","Timestamp","Fabric transaction"]}>
            {history.data.items.map(e=><tr key={e.transactionId+e.eventPosition}><td><strong>{label(e.event)}</strong></td><td>{e.blockNumber}</td>
              <td>{e.transactionPosition}</td><td className="nowrap">{date(e.timestamp)}</td><td><CopyId value={e.transactionId}/></td></tr>)}
          </Table>:<Empty message="No committed events have been indexed."/>}
        </Data>
      </Panel>
    </>}</Data>
  </>;
}
