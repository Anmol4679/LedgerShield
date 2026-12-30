import { lazy, Suspense, useState } from "react";
import type { UseQueryResult } from "@tanstack/react-query";
import { ArrowRight, Check, CircleDashed, Fingerprint, LockKeyhole } from "lucide-react";
import type { z } from "zod";
import { assessment, hash } from "./contracts";
import type { Payment, Report } from "./contracts";
import { bank, date, rupees } from "./format";
import { banks } from "./guided-data";
import type { GuidedRun, historical } from "./guided-data";
import { hashCanonical, modifiedCanonical } from "./report-verification";
import { CopyId, Data, Notice, Pill, Table } from "./ui";

const FlowGraph = lazy(() => import("./graph").then(module => ({default:module.FlowGraph})));
export type Scores = z.infer<typeof assessment>[];

export function Transfer({payment}:{payment:Payment}) {
  return <div className="guide-transfer"><div><span className="muted">Sender · {bank(payment.senderMSP)}</span>
    <code>{payment.senderAccountId}</code></div><ArrowRight aria-hidden="true" size={20}/>
    <div><span className="muted">Receiver · {bank(payment.receiverMSP)}</span><code>{payment.receiverAccountId}</code></div>
    <strong>{rupees(payment.amountPaise)}</strong><Pill value={payment.status}/></div>;
}

export function BankScores({scores}:{scores:Scores}) {
  return <div className="guide-score-row">{banks.map(msp => {
    const value=scores.find(item=>item.assessorMSP===msp);
    return <div key={msp}><span>{bank(msp)} assessment</span><strong>{value?value.score.toLocaleString():"Pending"}</strong>
      {value&&<small> / 10,000</small>}</div>;
  })}</div>;
}

export function NormalProgress({run,scores}:{run:GuidedRun;scores:Scores}) {
  const steps=[
    ["Payment initiated",!!run.tx],
    ["Funds reserved",!!run.payment],
    ["Bank A assessment",scores.some(a=>a.assessorMSP==="Org1MSP")],
    ["Bank B assessment",scores.some(a=>a.assessorMSP==="Org2MSP")],
    ["Fabric decision",!!run.payment&&run.payment.status!=="AWAITING_ASSESSMENTS"],
  ] as const;
  return <ol className="guide-lifecycle" aria-label="Payment progression">
    {steps.map(([name,done])=><li key={name}>{done?<Check size={16}/>:<CircleDashed size={16}/>}
      <span>{name}</span><small>{done?"Confirmed":"Waiting"}</small></li>)}
  </ol>;
}

export function Balances({run}:{run:GuidedRun}) {
  if(!run.plan || run.balances.length!==2) return <p className="muted">Waiting for both balances to appear in the ledger projection.</p>;
  const positions={Org1MSP:0,Org2MSP:1} as const;
  return <Table columns={["Bank","Settled before","Settled now","Reserved before","Reserved now"]}>
    {run.balances.map(entry=>{const before=run.plan!.before[positions[entry.bank]];
      return <tr key={entry.bank}><td>{bank(entry.bank)}</td><td>{rupees(before[0])}</td>
        <td>{rupees(entry.settledPaise)}</td><td>{rupees(before[1])}</td><td>{rupees(entry.reservedPaise)}</td></tr>;
    })}</Table>;
}

export function MoneyFlow({payment,graph,loaded,onLoad}:{payment:Payment;graph:UseQueryResult<z.infer<typeof historical>>;
  loaded:boolean;onLoad:()=>void}) {
  const [selection,setSelection]=useState<{kind:"node"|"edge";id:string}|null>(null);
  const edges=graph.data?.items.slice(0,60);
  const selected=edges?.find(item=>selection?.kind==="edge"&&selection.id===item.paymentId);
  const candidate=selection?.kind==="edge" && selection.id===payment.paymentId;
  return <div className="guide-graph">
    <Transfer payment={payment}/>
    {!loaded&&<button type="button" className="primary" onClick={onLoad}>Load historical graph</button>}
    {loaded&&<Data loading={graph.isPending} error={graph.error} retry={graph.refetch}>{graph.data&&edges&&<>
      <p className="muted">The graph shows transfers visible to your bank before the candidate’s reservation in block {graph.data.cutoff.blockNumber}, position {graph.data.cutoff.transactionPosition}. The dashed arrow marks the candidate separately from that history.</p>
      <Suspense fallback={<p role="status">Loading graph controls…</p>}>
        <FlowGraph edges={edges} selected={selection} setSelected={setSelection} candidate={payment.paymentId} path={[]} proposal={payment}/>
      </Suspense>
      {graph.data.items.length>edges.length&&<p className="muted">Showing the first {edges.length} historical transfers. Open the full graph in Advanced Dashboard for more.</p>}
      {!edges.length&&<p className="muted">There were no visible historical transfers at this reservation.</p>}
      <label className="guide-edge-select">Inspect a transfer
        <select value={selection?.kind==="edge"?selection.id:""} onChange={e=>setSelection(e.target.value?{kind:"edge",id:e.target.value}:null)}>
          <option value="">Select an edge</option><option value={payment.paymentId}>Candidate · {rupees(payment.amountPaise)}</option>
          {edges.map(edge=><option key={edge.paymentId} value={edge.paymentId}>Settled · {rupees(edge.amountPaise)} · {date(edge.settledAt)}</option>)}
        </select>
      </label>
      {selected&&<p role="status"><strong>{rupees(selected.amountPaise)}</strong> settled on {date(selected.settledAt)} from <code>{selected.senderAccountId}</code> to <code>{selected.receiverAccountId}</code>.</p>}
      {candidate&&<p role="status"><strong>{rupees(payment.amountPaise)}</strong> candidate reserved on {date(payment.createdAt)}. Its current status is <Pill value={payment.status}/>.</p>}
      {!selected&&!candidate&&selection&&<p role="status">Account <code>{selection.id}</code></p>}
    </>}</Data>}
  </div>;
}

export interface IntegrityResult {
  original: string;
  modified: string;
  originalHash: string;
  modifiedHash: string;
  originalVerified: boolean;
  modifiedVerified: boolean;
  committedHash: string;
  transactionId: string;
}

export async function checkReport(report:Report):Promise<IntegrityResult> {
  const {canonical,onChainReportHash,assessmentTransactionId,verification}=report;
  if(!canonical || !onChainReportHash || !hash.safeParse(assessmentTransactionId).success) {
    throw new Error("Waiting for the report and its committed Fabric reference.");
  }
  const modified=modifiedCanonical(canonical);
  const [originalHash,modifiedHash]=await Promise.all([hashCanonical(canonical),hashCanonical(modified)]);
  return {original:canonical,modified,originalHash,modifiedHash,
    originalVerified:verification==="VERIFIED"&&originalHash===onChainReportHash,
    modifiedVerified:modifiedHash===onChainReportHash,committedHash:onChainReportHash,transactionId:assessmentTransactionId!};
}

export function IntegrityEvidence({result}:{result:IntegrityResult}) {
  return <>
    <p><LockKeyhole size={15}/> Committed SHA-256 digest <CopyId value={result.committedHash} full/></p>
    <p>Fabric attestation <CopyId value={result.transactionId}/></p>
    <div className="guide-proofs">{[
      ["Original report",result.original,result.originalHash,result.originalVerified],
      ["Modified copy",result.modified,result.modifiedHash,result.modifiedVerified],
    ].map(([name,contents,digest,match])=><section key={String(name)}><h3>{name}</h3>
      <p><Pill value={match?"VERIFIED":"MISMATCH"}/></p><CopyId value={String(digest)} full/>
      <details><summary>Report data</summary><pre>{contents}</pre></details>
    </section>)}</div>
    {result.originalVerified&&!result.modifiedVerified&&
      <Notice kind="success"><Fingerprint size={16}/> Fabric matches the original report. Changing the copy produces a different hash.</Notice>}
  </>;
}
