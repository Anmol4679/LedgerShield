import { useEffect,useState } from "react";
import { ArrowRight, ChartNoAxesCombined, CircleDot, Database, FileKey2, Fingerprint, Network, ShieldAlert, Workflow } from "lucide-react";
import { z } from "zod";
import { queryString,useAuth,useRead } from "./api";
import { alert,dependencies,event,ledger,metrics,page } from "./contracts";
import { bank,date,label,short } from "./format";
import { CopyId,Data,Empty,Notice,Pager,Panel,Pill,Table } from "./ui";

export function Alerts(){
  const [status,setStatus]=useState(""),[q,setQ]=useState(""),[min,setMin]=useState(""),[sort,setSort]=useState("newest");
  const [offset,setOffset]=useState(0),[selected,setSelected]=useState("");
  const records=useRead("/alerts"+queryString({status,q:q.trim(),offset,minScore:min,sort}),page(alert),{poll:14000});
  const focus=records.data?.items.find(item=>item.paymentId===selected);
  return <><div className="page-intro"><div><h1>Fraud alerts</h1><p>Simulated compliance monitoring for payments with committed Fabric holds.</p></div></div>
    <Panel title="Compliance alerts" actions={<ShieldAlert size={19}/>}>
      <div className="filters panel-pad"><label>Search ID<input value={q} maxLength={64} onChange={e=>{setQ(e.target.value);setOffset(0);}} placeholder="Payment or account"/></label>
      <label>Alert status<select value={status} onChange={e=>{setStatus(e.target.value);setOffset(0);}}><option value="">All alerts</option><option value="HOLD">Open</option><option value="resolved">Resolved</option><option value="SETTLED">Settled</option><option value="REJECTED">Rejected</option></select></label>
      <label>Minimum bank score<select value={min} onChange={e=>{setMin(e.target.value);setOffset(0);}}><option value="">Any score</option><option value="6000">60 / 100</option><option value="8000">80 / 100</option></select></label>
      <label>Order<select value={sort} onChange={e=>{setSort(e.target.value);setOffset(0);}}><option value="newest">Newest first</option><option value="oldest">Oldest first</option></select></label></div>
      <Data loading={records.isPending} error={records.error} retry={records.refetch}>{records.data&&<>
        {records.data.items.length?<Table columns={["Alert / payment","Created","Bank A","Bank B","Payment status","Review"]}>
          {records.data.items.map(r=><tr key={r.holdTransactionId}><td><button className="link" onClick={()=>setSelected(r.paymentId)}>{short(r.paymentId)}</button></td>
          <td className="nowrap">{date(r.openedAt)}</td><td>{r.riskScores.Org1MSP??"—"}</td><td>{r.riskScores.Org2MSP??"—"}</td>
          <td><Pill value={r.status}/></td><td>{r.status==="HOLD"?"In review":"Resolved"}</td></tr>)}</Table>:<Empty message="No compliance alerts match these filters."/>}
        <Pager offset={offset} next={records.data.page.nextOffset} onPage={setOffset}/></>}</Data>
    </Panel>
    {focus&&<Panel title="Alert evidence" actions={<button onClick={()=>setSelected("")}>Close details</button>}><div className="panel-pad">
      <div className="kv"><span>Alert ID · hold transaction</span><CopyId value={focus.holdTransactionId}/></div>
      <div className="kv"><span>Hold block</span><strong>{focus.holdBlock}</strong></div>
      <div className="kv"><span>Policy</span><strong>{focus.policyVersion??"Unavailable"}</strong></div>
      <div className="kv"><span>Payment route</span><code>{focus.senderAccountId} → {focus.receiverAccountId}</code></div>
      {focus.resolutionTransactionId&&<div className="kv"><span>Resolution</span><CopyId value={focus.resolutionTransactionId}/></div>}
      {focus.mlAssessments.length?focus.mlAssessments.map(r=><div className="alert-evidence" key={r.bank}>
        <h3>{bank(r.bank)}</h3><div className="kv"><span>Model version</span><code>{r.modelVersion}</code></div>
        <div className="kv"><span>Stored report state</span><Pill value={r.state}/></div>
        <ul className="indicators">{r.observedIndicators.map(x=><li key={x}>{x}</li>)}</ul>
      </div>):<Empty message="No original ML reports are available for this alert."/>}
      <div className="actions"><a className="button primary" href={"#/payments/"+focus.paymentId}>Payment and report verification <ArrowRight size={15}/></a>
        <a className="button" href={"#/graph/"+focus.paymentId}>Historical money flow</a></div>
    </div></Panel>}
  </>;
}
export function LedgerExplorer({query}:{query:string}){
  const [q,setQ]=useState(query),[offset,setOffset]=useState(0);
  useEffect(()=>{setQ(query);setOffset(0);},[query]);
  const entries=useRead("/ledger/events"+queryString({q:q.trim(),offset}),page(event),{poll:15000});
  const health=useRead("/ledger/status",ledger,{accept:[503],poll:18000});
  const infrastructure=useRead("/system/dependencies",dependencies,{poll:30000});
  return <><div className="page-intro"><div><h1>Ledger Explorer</h1><p>Indexed events from valid Fabric commits within your bank’s scope.</p></div></div>
    <div className="funds card-funds"><div><span>Channel</span><strong>{health.data?.channel??"Unknown"}</strong></div>
      <div><span>Chaincode definition</span><strong>{infrastructure.data?.chaincode?infrastructure.data.chaincode.version+" · seq "+infrastructure.data.chaincode.sequence:"Unavailable"}</strong></div>
      <div><span>Last indexed block</span><strong>{health.data?.lastProcessedBlock??"Unknown"}</strong></div></div>
    <Panel title="Committed event log" actions={<FileKey2 size={18}/>}><div className="filters panel-pad"><label>Search record, transaction or block<input value={q} maxLength={64} onChange={e=>{setQ(e.target.value);setOffset(0);}} placeholder="Payment ID, hash or block"/></label></div>
      <Data loading={entries.isPending} error={entries.error} retry={entries.refetch}>{entries.data&&<>
        {entries.data.items.length?<Table columns={["Event","Record","Block / Tx","Validation","Fabric transaction","Timestamp"]}>
          {entries.data.items.map(r=><tr key={r.transactionId+r.eventPosition}><td><strong>{label(r.event)}</strong></td>
          <td>{r.paymentId?<a className="table-link" href={"#/payments/"+r.paymentId}>{short(r.paymentId)}</a>:<code>{short(r.recordId??"—")}</code>}</td>
          <td>{r.blockNumber} / {r.transactionPosition}</td><td><Pill value={r.validation??"UNKNOWN"}/></td>
          <td><CopyId value={r.transactionId}/></td><td className="nowrap">{date(r.timestamp)}</td></tr>)}</Table>:<Empty/>}
        <Pager offset={offset} next={entries.data.page.nextOffset} onPage={setOffset}/></>}</Data>
    </Panel><p className="meta">Open a payment to verify its bank reports, inspect assessments, and test a modified report copy.</p>
  </>;
}
const chartLabels:Record<string,string>={"model-comparison":"Model comparison","confusion-matrices":"Confusion matrices","precision-recall":"Precision–recall curves",
  "roc":"ROC curves","graph-feature-importance":"Graph model feature importance"};
function ResearchChart({name}:{name:string}){
  const {session}=useAuth(),[src,setSrc]=useState(""),[error,setError]=useState(false);
  useEffect(()=>{
    const control=new AbortController();
    let url="";
    void fetch("/api/research/charts/"+encodeURIComponent(name),{headers:{Authorization:"Bearer "+session!.token},redirect:"error",signal:control.signal})
      .then(r=>{if(!r.ok)throw new Error();return r.blob();}).then(blob=>{if(!control.signal.aborted){url=URL.createObjectURL(blob);setSrc(url);}})
      .catch(()=>{if(!control.signal.aborted)setError(true);});
    return ()=>{control.abort();if(url)URL.revokeObjectURL(url);};
  },[name,session]);
  return <Panel title={chartLabels[name]??name}>{error?<Empty message="Chart unavailable."/>:src?
    <img className="research-figure" src={src} alt={chartLabels[name]??name}/>:<div className="skeleton" role="status" aria-label="Loading chart"><i/><i/><i/></div>}</Panel>;
}
export function Analytics(){
  const query=useRead("/research/metrics",metrics),model=useRead("/system/dependencies",dependencies,{poll:30000});
  const a=query.data,graph=a?.models.find(m=>m.schema==="temporal-graph-v1"),test=a?.panels.test;
  return <><div className="page-intro"><div><h1>ML Analytics</h1><p>Offline synthetic research evaluation at the fixed operational threshold.</p></div><ChartNoAxesCombined size={24}/></div>
    <Data loading={query.isPending} error={query.error} retry={query.refetch}>{a&&<>
      <div className="funds card-funds"><div><span>Generated payments</span><strong>{Object.values(a.panels).reduce((n,p)=>n+p.rows,0).toLocaleString()}</strong></div>
        <div><span>Independent holdout</span><strong>{test?.rows.toLocaleString()??"—"}</strong></div>
        <div><span>Operational threshold</span><strong>{graph?.operational.threshold.toLocaleString()??"—"} / 10,000</strong></div></div>
      {graph&&test&&<Notice kind="warn">Graph model missed {graph.operational.falseNegatives} of {test.suspicious} labeled suspicious holdout payments at the fixed threshold. These are synthetic evaluation results.</Notice>}
      <Panel title="Holdout model comparison"><Table columns={["Model","Accuracy","Precision","Recall","F1","Average precision","ROC-AUC","False positive","False negative"]}>
        {a.models.map(x=><tr key={x.schema}><td><strong>{x.schema==="temporal-graph-v1"?"Graph-enhanced RF":"Transaction-only RF"}</strong></td>
          {[x.operational.accuracy,x.operational.precision,x.operational.recall,x.operational.f1,x.operational.averagePrecision,x.operational.rocAuc].map((n,i)=><td key={i}>{n.toFixed(3)}</td>)}
          <td>{x.operational.falsePositives}</td><td>{x.operational.falseNegatives}</td></tr>)}</Table></Panel>
      <div className="split even"><Panel title="Experiment design"><div className="panel-pad">
        <p>Chronological training and validation panels, with an independently seeded synthetic holdout. The historical feature cutoff precedes each reservation.</p>
        {Object.entries(a.panels).map(([name,v])=><div className="kv" key={name}><span>{label(name)}</span><strong>{v.normal} normal · {v.suspicious} suspicious</strong></div>)}
        <div className="kv"><span>Generator / training seed</span><code>{a.dataset.generatorVersion} · {a.trainingSeed}</code></div>
        <div className="kv"><span>Dataset digest</span><CopyId value={a.dataset.datasetSha256}/></div>
        <div className="kv"><span>Live model</span><code>{model.data?.ml.modelVersion??"Unavailable"}</code></div>
        {model.data?.ml.modelDigest&&<div className="kv"><span>Live model digest</span><CopyId value={model.data.ml.modelDigest}/></div>}
      </div></Panel>
      <Panel title="Graph feature importance"><div className="distribution">{Object.entries(a.graphImpurityImportance).sort((x,y)=>y[1]-x[1]).slice(0,7)
        .map(([key,value])=><div className="distribution-row" key={key}><span>{key.replaceAll("_"," ")}</span><strong>{(value*100).toFixed(1)}%</strong>
          <div className="bar-track"><i className="bar-blue" style={{width:value*100+"%"}}/></div></div>)}</div></Panel></div>
      <div className="split even">{a.charts.filter(name=>["confusion-matrices","precision-recall","roc"].includes(name)).map(name=><ResearchChart key={name} name={name}/>)}</div>
    </>}</Data>
  </>;
}
const healthState=(value:string|null|undefined)=>value==="up"?"Online":value==="down"||value==="unavailable"?"Unavailable":"UNKNOWN";
export function Health(){
  const indices=useRead("/ledger/status",ledger,{accept:[503],poll:12000});
  const systems=useRead("/system/dependencies",dependencies,{poll:16000});
  const data=systems.data,idx=indices.data;
  const worker=data?.worker;
  const heartbeat=worker?.worker?.heartbeat;
  const workerHealth=heartbeat?(Date.now()-Date.parse(heartbeat)<30000?"Online":"Degraded"):"UNKNOWN";
  const tiles=[
    ["Express",healthState(data?.express),"Authenticated API",CircleDot],
    ["PostgreSQL",healthState(idx?.postgres),"Read model",Database],
    ["Fabric Gateway",healthState(idx?.fabricGateway),idx?.channel??"Channel unavailable",Network],
    ["FastAPI",data?.ml.status==="up"&&!data.ml.available?"Degraded":healthState(data?.ml.status),data?.ml.available?"Pinned model loaded":"Model unavailable",Workflow],
    ["Indexer",idx?.caughtUp==null?"UNKNOWN":idx.caughtUp?"Online":"Degraded",idx?.lagBlocks!=null?idx.lagBlocks+" blocks behind":"Lag unavailable",ChartNoAxesCombined],
    ["Assessment worker",workerHealth,heartbeat?date(heartbeat):"Heartbeat unavailable to this session",Fingerprint],
  ] as const;
  return <><div className="page-intro"><div><h1>System Health</h1><p>Independent observations of the ledger, projection and inference services.</p></div>
    <button onClick={()=>{void indices.refetch();void systems.refetch();}}>Refresh checks</button></div>
    {(indices.error||systems.error)&&<Notice kind="error">{indices.error?.message??systems.error?.message}. Some service observations are unavailable.</Notice>}
    <div className="stats health-stats">{tiles.map(([name,status,detail,Icon])=><article className="stat" key={name}>
      <div className="stat-top"><span>{name}</span><span className="metric-icon blue"><Icon size={17}/></span></div><Pill value={status}/><small>{detail}</small></article>)}</div>
    <div className="split even"><Panel title="Fabric and projection"><div className="panel-pad">
      <div className="kv"><span>Channel</span><strong>{idx?.channel??"Unavailable"}</strong></div>
      <div className="kv"><span>Chaincode definition</span><strong>{data?.chaincode?data.chaincode.version+" · sequence "+data.chaincode.sequence:"Unavailable"}</strong></div>
      {data?.peers.map(p=><div className="kv" key={p.bank}><span>{bank(p.bank)} peer · {p.height??"—"}</span><Pill value={healthState(p.status)}/></div>)}
      <div className="kv"><span>Ledger height</span><strong>{idx?.ledgerHeight??"—"}</strong></div>
      <div className="kv"><span>Checkpoint / next block</span><strong>{idx?.nextBlock??"—"}</strong></div>
      <div className="kv"><span>Last indexed block</span><strong>{idx?.lastProcessedBlock??"—"}</strong></div>
      <div className="kv"><span>Last indexed at</span><strong>{date(idx?.lastProcessedAt)}</strong></div>
    </div></Panel><Panel title="Model and assessment worker"><div className="panel-pad">
      <div className="kv"><span>Loaded model</span><code>{data?.ml.modelVersion??"Unavailable"}</code></div>
      <div className="kv"><span>Feature schema</span><code>{data?.ml.featureSchemaVersion??"Unavailable"}</code></div>
      {data?.ml.modelDigest&&<div className="kv"><span>Artifact digest</span><CopyId value={data.ml.modelDigest}/></div>}
      {worker?<><div className="kv"><span>Waiting for indexer</span><strong>{worker.waitingForIndex}</strong></div>
        {worker.jobs.map(job=><div key={job.state} className="kv"><Pill value={job.state}/><strong>{job.count}</strong></div>)}
        <div className="kv"><span>Worker observation</span><strong>{worker.worker?.last_result??"Unknown"}</strong></div>
      </>:<p className="meta">Detailed worker counts require a reviewer credential.</p>}
    </div></Panel></div>
    <p className="meta">Services observed {date(data?.observedAt)}.</p>
  </>;
}
export const demoStatus=z.object({enabled:z.boolean(),busy:z.boolean(),cooldownSeconds:z.number()});
