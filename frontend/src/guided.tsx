import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { ArrowLeft, ArrowRight, ChevronRight, RotateCcw, ShieldCheck } from "lucide-react";
import { z } from "zod";
import { ApiError, useApi, useAuth, useRead } from "./api";
import { metrics, submission } from "./contracts";
import type { Org } from "./contracts";
import { bank, date, roleLabel, rupees } from "./format";
import { balanceProof, banks, guidedHealth, historical, initialProgress, loadProgress,
  startResult, storeProgress, useEvidence, useRun } from "./guided-data";
import type { DemoProgress, GuidedRun, Scenario } from "./guided-data";
import { Balances, BankScores, checkReport, IntegrityEvidence, MoneyFlow, NormalProgress, Transfer } from "./guided-evidence";
import type { IntegrityResult } from "./guided-evidence";
import { CopyId, Data, Modal, Notice, Pill, Table } from "./ui";
import "./guided.css";

const steps = [
  ["System verification","Check that the services needed to demonstrate a payment are ready."],
  ["Normal payment","Use a fresh synthetic payment to see how funds are reserved and assessed."],
  ["Suspicious payment","Prepare a synthetic money-flow pattern and see what Fabric does with both bank scores."],
  ["Money flow visualization","Compare the candidate payment with transfers that settled before it was reserved."],
  ["Dual-bank approval","Show what happens after one approval, then authorize settlement as the second bank."],
  ["Payment rejection","Prepare a separate flagged payment and show how rejection releases the reservation."],
  ["Blockchain integrity verification","Check the original assessment with Fabric, then compare it with a deliberately modified copy."],
  ["Research results and conclusion","Compare the two models on synthetic data and review the transactions from this demonstration."],
] as const;
const options = [["fabric","Hyperledger Fabric","The ledger is unreachable."],
  ["postgres","PostgreSQL","The database is unreachable."],["express","Express API","The dashboard cannot reach the API."],
  ["inference","FastAPI model","The pinned risk model is unavailable."],
  ["indexer","Indexer","The indexer is offline or behind the ledger."],
  ["worker","Assessment worker","The worker has no recent heartbeat."]] as const;
const permits = {"account-admin":"Create synthetic accounts for your bank", "payment-operator":"Initiate payments from your bank",
  "risk-assessor":"Record assessments for permitted fixtures through the API",reviewer:"Approve or reject eligible payments for your bank"};
const availability = z.object({enabled:z.boolean(),busy:z.boolean(),cooldownSeconds:z.number()});

function SwitchRole({msp,role}:{msp:Org;role:"reviewer"|"payment-operator"}) {
  const {logout}=useAuth();
  const variable="LS_TOKEN_"+(msp==="Org1MSP"?"ORG1":"ORG2")+"_"+role.toUpperCase().replaceAll("-","_");
  return <div className="guide-switch"><p>Sign in as <strong>{bank(msp)} {roleLabel(role).toLowerCase()}</strong>. Use <code>{variable}</code> from your local credential file.</p>
    <button className="primary" onClick={logout}>Switch to {bank(msp)} {roleLabel(role).toLowerCase()}</button></div>;
}

function Reference({label,id}:{label:string;id:string|undefined|null}) {
  return id?<p className="guide-ref"><span>{label}</span><CopyId value={id}/></p>:null;
}

function ReviewControl({run,kind,bankMsp,keyId,attempt,onRetry,onCommitted}:{run:GuidedRun;kind:"approve"|"reject";
  bankMsp:Org;keyId:string;attempt:number;onRetry:()=>void;onCommitted:()=>void}) {
  const api=useApi();
  const [confirm,setConfirm]=useState(false),[busy,setBusy]=useState(false);
  const [message,setMessage]=useState<{text:string;warning:boolean;tx?:string}>();
  const [submitted,setSubmitted]=useState(false);
  const [uncertain,setUncertain]=useState(false);
  const lock=useRef(false);
  const decision=kind==="approve"?"APPROVE":"REJECT";
  const reasonCode=kind==="approve"?"VERIFIED_PAYMENT":"SUSPECTED_FRAUD";
  async function submit() {
    if(lock.current || !run.payment) return;
    lock.current=true;
    setBusy(true);setMessage(undefined);
    try {
      const response=await api("/payments/"+run.payment.paymentId+"/reviews",submission,{
        body:{decision,reasonCode},key:"guide-"+keyId+"-"+bankMsp+"-"+kind+"-"+attempt,
      });
      setUncertain(response.outcome==="UNKNOWN");
      setSubmitted(response.outcome==="VALID");
      setMessage({text:response.outcome==="VALID"?"Fabric validated the decision. Waiting for the dashboard to show it.":
        "The outcome is unconfirmed. Check the original request before submitting again.",
        warning:response.outcome==="UNKNOWN",tx:response.transactionId});
    } catch(error) {
      const definite=error instanceof ApiError && ["INVALID","REJECTED"].includes(error.outcome??"");
      if(definite) onRetry();
      setUncertain(!definite);
      setMessage({text:error instanceof Error?error.message:"The decision is unconfirmed.",warning:true});
    } finally {
      onCommitted();setConfirm(false);setBusy(false);lock.current=false;
    }
  }
  return <>
    {message&&<Notice kind={message.warning?"warn":"info"}>{message.text}<Reference label="Transaction" id={message.tx}/></Notice>}
    {!submitted&&<button className={kind==="reject"?"danger":"primary"} disabled={busy}
      onClick={()=>setConfirm(true)}>{uncertain?"Check original decision":(kind==="reject"?"Reject":"Approve")+" as "+bank(bankMsp)}</button>}
    {confirm&&<Modal title={uncertain?"Check the original decision":kind==="approve"?"Confirm approval":"Confirm rejection"} close={()=>!busy&&setConfirm(false)}>
      <div className="dialog-form"><p>{bank(bankMsp)} · {rupees(run.payment!.amountPaise)} · {kind==="approve"?"Verified payment":"Suspected fraud"}</p>
        <div className="actions"><button disabled={busy} onClick={()=>setConfirm(false)}>Cancel</button>
          <button disabled={busy} className={kind==="reject"?"danger":"primary"} onClick={()=>void submit()}>
            {busy?"Waiting for Fabric…":uncertain?"Check with Fabric":"Confirm "+(kind==="approve"?"approval":"rejection")}</button></div>
      </div>
    </Modal>}
  </>;
}

export function GuidedDemo() {
  const {session,cache}=useAuth();
  const api=useApi();
  const actor=session!.principal;
  const [progress,setProgress]=useState(loadProgress);
  const [resumed,setResumed]=useState(()=>Object.keys(loadProgress().keys).length>0);
  const [restart,setRestart]=useState(false),[finished,setFinished]=useState(false);
  const [graphOpen,setGraphOpen]=useState(false);
  const [error,setError]=useState("");
  const [starting,setStarting]=useState<Scenario|null>(null);
  const startLock=useRef(false);
  const [integrity,setIntegrity]=useState<IntegrityResult>();
  const [verifying,setVerifying]=useState(false);
  const heading=useRef<HTMLHeadingElement>(null);

  const step=progress.step;
  const canStart=actor.org===1&&actor.role==="payment-operator";
  const health=useRead("/demo/health",guidedHealth,{enabled:false});
  const normal=useRun(progress.keys.normal,step===1);
  const suspicious=useRun(progress.keys.review,step===2||step===4);
  const rejection=useRun(progress.keys.rejection,step===5);
  const runQueries={normal,review:suspicious,rejection};
  const needsPreparation=step===1?!normal.data?.payment:step===2?
    !suspicious.data?.payment||suspicious.data.payment.status==="SETTLED":step===5&&
    (!rejection.data?.payment||rejection.data.payment.status==="SETTLED");
  const demoAvailability=useRead("/demo/status",availability,{enabled:canStart&&needsPreparation&&!starting,poll:5000});
  const normalEvidence=useEvidence(normal.data?.payment?.paymentId,{
    scores:step===1||step===7,reports:step===1,reviews:false,alert:false,poll:step===1,
  });
  const reviewEvidence=useEvidence(suspicious.data?.payment?.paymentId,{
    scores:step===2,reports:step===2||step===6||step===7,reviews:step===4||step===7,alert:step===2||step===7,
    poll:step===2||step===4||step===6,
  });
  const rejectionEvidence=useEvidence(rejection.data?.payment?.paymentId,{
    scores:step===5,reports:false,reviews:false,alert:step===5,poll:step===5,
  });
  const target=suspicious.data?.payment;
  const graph=useRead("/payments/"+target?.paymentId+"/graph",historical,{enabled:step===3&&graphOpen&&!!target});
  const evaluation=useRead("/research/metrics",metrics,{enabled:step===7});

  const normalScores=normalEvidence.scores.data?.items??[];
  const suspiciousScores=reviewEvidence.scores.data?.items??[];
  const alert=reviewEvidence.alerts.data?.items.find(entry=>entry.paymentId===target?.paymentId);
  const reviewRows=reviewEvidence.reviews.data?.items??[];
  const firstApproval=reviewRows.find(entry=>entry.decision==="APPROVE");
  const firstHeld=!!firstApproval&&reviewEvidence.events.data?.items.some(
    event=>event.transactionId===firstApproval.transactionId&&event.event==="ReviewRecorded"&&event.payload.status==="HOLD");
  const bothApproved=banks.every(bank=>reviewRows.some(entry=>entry.reviewerMSP===bank&&entry.decision==="APPROVE"));
  const reviewerNeeded=firstApproval?.reviewerMSP==="Org1MSP"?"Org2MSP":"Org1MSP";
  const rejectTarget=rejection.data?.payment;
  const bankReports=reviewEvidence.reports.data?.items??[];
  const report=bankReports.find(item=>item.msp==="Org1MSP"&&item.canonical&&item.onChainReportHash&&item.assessmentTransactionId);
  const cutoff=evaluation.data?.models.find(model=>model.schema==="temporal-graph-v1")?.operational.threshold;

  function save(next:DemoProgress) {
    try {storeProgress(next);setProgress(next);return true;}
    catch {setError("The browser could not save this demonstration. Enable local session storage before starting a payment.");return false;}
  }
  function go(next:number) {
    if(save({...progress,step:next})) {
      setError("");setFinished(false);
      requestAnimationFrame(()=>{heading.current?.focus();window.scrollTo(0,0);});
    }
  }
  async function start(scenario:Scenario, fresh=false) {
    if(startLock.current || !canStart) return;
    const key=(!fresh&&progress.keys[scenario])||crypto.randomUUID();
    if(!save({...progress,keys:{...progress.keys,[scenario]:key}})) return;
    startLock.current=true;setStarting(scenario);setError("");
    try {
      await api("/demo/scenarios",startResult,{body:{scenario},key});
    } catch(error) {
      setError(error instanceof Error?error.message:"The reservation is unconfirmed. Check the original request.");
    } finally {
      startLock.current=false;setStarting(null);
      if(progress.keys[scenario]===key) void runQueries[scenario].refetch();
    }
  }
  const reportHash=report?.onChainReportHash;
  const originalVerified=integrity?.committedHash===reportHash&&integrity?.originalVerified===true&&integrity.modifiedVerified===false;
  useEffect(()=>{
    if(step!==7 || !report || originalVerified) return;
    let active=true;
    void checkReport(report).then(result=>{if(active)setIntegrity(result);})
      .catch(()=>{if(active)setError("The report could not be verified.");});
    return ()=>{active=false;};
  },[step,report,originalVerified]);

  async function verify() {
    if(!report)return;
    setVerifying(true);setError("");
    try{setIntegrity(await checkReport(report));}
    catch(error){setError(error instanceof Error?error.message:"Report verification failed.");}
    finally{setVerifying(false);}
  }

  function prepare(scenario:Scenario,label:string) {
    const query=runQueries[scenario];
    const value=query.data;
    if(!canStart&&!value?.payment) return <SwitchRole msp="Org1MSP" role="payment-operator"/>;
    if(starting===scenario) return <p role="status">Preparing synthetic history and waiting for Fabric validation…</p>;
    if(!progress.keys[scenario])return prepareButton(scenario,label);
    if(query.error instanceof ApiError&&query.error.status===404) {
      return prepareButton(scenario,"Resume original request");
    }
    if(query.error)return <Notice kind="error">The demo status is unavailable. <button className="link" onClick={()=>void query.refetch()}>Check again</button></Notice>;
    if(value?.state==="UNCONFIRMED")return <Notice kind="warn">A committed reservation has not appeared for run <code>{value.runName}</code>.
      The previous request is still tracked for reconciliation.</Notice>;
    if(!value?.payment)return <><p role="status">{value?.tx?"Fabric validated the reservation. Waiting for the indexer.":"Waiting for preparation and the Fabric reservation."}</p>
      <Reference label="Reservation transaction" id={value?.tx}/></>;
    return null;
  }

  function prepareButton(scenario:Scenario,label:string,fresh=false) {
    const ready=demoAvailability.data;
    if(demoAvailability.error)return queryIssue(demoAvailability);
    if(!ready)return <p role="status">Checking whether fixture preparation is available…</p>;
    if(!ready.enabled)return <Notice kind="warn">Fixture preparation is disabled. Start LedgerShield with the browser demo enabled.</Notice>;
    return <><button className="primary" disabled={!!starting||ready.busy||ready.cooldownSeconds>0}
      onClick={()=>void start(scenario,fresh)}>{label}</button>
      {(ready.busy||ready.cooldownSeconds>0)&&<p role="status">A previous fixture is finishing. This action will be available shortly.</p>}</>;
  }

  function reviewControl(kind:"approve"|"reject", msp:Org, run:GuidedRun) {
    if(actor.role!=="reviewer" || actor.msp!==msp) return <SwitchRole msp={msp} role="reviewer"/>;
    const scenario=kind==="approve"?"review":"rejection";
    const slot=progress.keys[scenario]!;
    const attemptKey=scenario+":"+msp;
    return <ReviewControl key={slot+msp} run={run} kind={kind} bankMsp={msp} keyId={slot} attempt={progress.attempts[attemptKey]??0}
      onRetry={()=>save({...progress,attempts:{...progress.attempts,[attemptKey]:(progress.attempts[attemptKey]??0)+1}})}
      onCommitted={()=>{
        void runQueries[scenario].refetch();
        if(kind==="approve") {void reviewEvidence.reviews.refetch();void reviewEvidence.events.refetch();}
      }}/>;
  }

  const checks=health.data;
  const verifiedReports=bankReports.filter(item=>item.verification==="VERIFIED");
  const normalReady=!!normal.data?.payment&&normal.data.payment.status!=="AWAITING_ASSESSMENTS"&&normalScores.length===2&&balanceProof(normal.data);
  const reviewReady=target?.status==="SETTLED"&&target.settlement?.method==="DUAL_BANK_REVIEW"&&bothApproved&&firstHeld&&balanceProof(suspicious.data);
  const rejected=rejectTarget?.status==="REJECTED"&&!!rejectTarget.rejection&&balanceProof(rejection.data);
  const allowedNext=[
    !!checks&&!health.isFetching&&!health.error&&Object.values(checks).every(Boolean),
    normalReady,
    !!target&&!!alert&&suspiciousScores.length===2&&verifiedReports.length===2,
    graphOpen&&!!graph.data&&!graph.error,
    reviewReady,
    rejected,
    originalVerified,
  ][step]===true;

  function terminalRef(run?:GuidedRun) {
    return run?.payment?.settlement?.transactionId??run?.payment?.rejection?.transactionId??run?.tx;
  }
  function queryIssue(query:{error:Error|null;refetch:()=>unknown}) {
    return query.error&&<Notice kind="error">{query.error instanceof ApiError?query.error.message:"Evidence is temporarily unavailable."}{" "}
      <button className="link" onClick={()=>query.refetch()}>Check again</button></Notice>;
  }

  let content:ReactNode;
  switch(step) {
    case 0:
      content=<>
        <ul className="guide-health">{options.map(([key,service,unavailable])=>{
          const status=health.error?(key==="express"?"Unavailable":"Unknown"):
            checks?(checks[key]?"Online":"Unavailable"):"Unchecked";
          return <li key={key}><strong>{service}</strong><Pill value={status}/>
            {status==="Unavailable"&&<p>{unavailable}</p>}</li>;
        })}</ul>
        {health.error&&<Notice kind="error">The API did not respond. Check that the LedgerShield backend is running, then try again.</Notice>}
        <button className="primary" disabled={health.isFetching} onClick={()=>void health.refetch()}>
          {health.isFetching?"Checking services…":"Check System"}</button>
      </>;
      break;
    case 1:
      content=<>
        {prepare("normal","Initiate normal payment")}
        {normal.data?.payment&&<>
          <Transfer payment={normal.data.payment}/><NormalProgress run={normal.data} scores={normalScores}/>
          <BankScores scores={normalScores}/>{queryIssue(normalEvidence.scores)}
          {normalEvidence.reports.data?.items.some(item=>item.errorCode==="ML_UNAVAILABLE")&&
            <Notice kind="warn">The risk model is temporarily unavailable. Funds remain reserved while the worker retries.</Notice>}
          {normal.data.payment.status==="HOLD"&&<Notice kind="warn">The model flagged this payment. Fabric held the funds for review.</Notice>}
          <Balances run={normal.data}/><Reference label="Reservation transaction" id={normal.data.tx}/>
          <Reference label="Settlement transaction" id={normal.data.payment.settlement?.transactionId}/>
        </>}
      </>;
      break;
    case 2: {
      const indicators=[...new Set(verifiedReports.flatMap(item=>item.observedIndicators??[]))];
      const threshold=6000; // The deployed contract's policy cutoff.
      content=<>
        {prepare("review","Initiate suspicious payment")}
        {target&&<>
          <Transfer payment={target}/><BankScores scores={suspiciousScores}/>
          <p>Hold threshold <strong>{threshold.toLocaleString()} / 10,000</strong></p>
          {target.status==="HOLD"&&<Notice kind="warn">Fabric has reserved the sender’s funds. The receiving bank has not been credited.</Notice>}
          {alert&&<div className="guide-alert"><h3>Compliance alert recorded</h3><p>Opened {date(alert.openedAt)} · Block {alert.holdBlock}</p>
            <Reference label="Hold transaction" id={alert.holdTransactionId}/></div>}
          {verifiedReports.length===2?<div><h3>Risk indicators observed</h3>{indicators.length?
            <ul className="indicators">{indicators.map(item=><li key={item}>{item}</li>)}</ul>:
            <p>The reports recorded no specific indicators for this candidate.</p>}</div>:
            <p role="status">Waiting for both verified assessment reports…</p>}
          {queryIssue(reviewEvidence.scores)}{queryIssue(reviewEvidence.alerts)}{queryIssue(reviewEvidence.reports)}
          {target.status==="SETTLED"&&!alert&&!reviewEvidence.alerts.isPending&&!reviewEvidence.alerts.error&&<>
            <Notice>The candidate settled. Select another fresh fixture to demonstrate a hold.</Notice>
            {canStart?prepareButton("review","Try another suspicious fixture",true):
              <SwitchRole msp="Org1MSP" role="payment-operator"/>}
          </>}
        </>}
      </>;
      break;
    }
    case 3:
      content=target?<MoneyFlow key={target.paymentId} payment={target} graph={graph} loaded={graphOpen} onLoad={()=>setGraphOpen(true)}/>:
        <Notice kind="warn">Waiting for the selected payment to appear.</Notice>;
      break;
    case 4:
      content=target&&suspicious.data?<><Transfer payment={target}/>
        <div className="guide-reviews">{banks.map(msp=>{
          const recorded=reviewRows.find(entry=>entry.reviewerMSP===msp);
          return <section key={msp}><h3>{bank(msp)} reviewer</h3><p>{recorded?<Pill value={recorded.decision}/>:"Awaiting decision"}</p>
            <Reference label="Review transaction" id={recorded?.transactionId}/></section>;
        })}</div>
        {firstHeld&&<Notice kind={target.status==="HOLD"?"warn":"info"}>After the first approval, Fabric kept this payment on hold.
          {target.status==="HOLD"&&balanceProof(suspicious.data)&&<> {rupees(target.amountPaise)} is still reserved.</>}</Notice>}
        {reviewReady&&<Notice kind="success">Two distinct bank approvals settled the payment.</Notice>}
        {queryIssue(reviewEvidence.reviews)}{queryIssue(reviewEvidence.events)}
        <Balances run={suspicious.data}/>
        {target.status==="HOLD"&&reviewEvidence.reviews.isSuccess&&reviewEvidence.events.isSuccess&&
          (!firstApproval||(firstHeld&&balanceProof(suspicious.data)))&&reviewControl("approve",reviewerNeeded,suspicious.data)}
      </>:<Notice kind="warn">Waiting for the held payment.</Notice>;
      break;
    case 5:
      content=<>
        {prepare("rejection","Prepare rejection payment")}
        {rejectTarget&&rejection.data&&<>
          <Transfer payment={rejectTarget}/><BankScores scores={rejectionEvidence.scores.data?.items??[]}/>
          {rejectTarget.status==="HOLD"&&balanceProof(rejection.data)&&reviewControl("reject",actor.role==="reviewer"?actor.msp:"Org1MSP",rejection.data)}
          {rejected&&<Notice kind="success">Rejected on Fabric. The reservation was released and settled balances stayed the same.</Notice>}
          <Balances run={rejection.data}/><Reference label="Rejection transaction" id={rejectTarget.rejection?.transactionId}/>
          {rejectTarget.status==="SETTLED"&&<>
            <Notice>This fixture settled. Prepare a new fixture to demonstrate rejection.</Notice>
            {canStart?prepareButton("rejection","Try another rejection fixture",true):
              <SwitchRole msp="Org1MSP" role="payment-operator"/>}
          </>}
        </>}
      </>;
      break;
    case 6:
      content=<>
        <p>Bank A’s assessment works as a fingerprint for the original report. Compare that fingerprint with Fabric’s recorded digest.</p>
        {queryIssue(reviewEvidence.reports)}
        {!report&&!reviewEvidence.reports.error&&<p role="status">Waiting for the verified assessment report…</p>}
        {report&&<button className="primary" disabled={verifying} onClick={()=>void verify()}>
          {verifying?"Checking report hashes…":"Verify report and modified copy"}</button>}
        {integrity?.committedHash===reportHash&&integrity&&<IntegrityEvidence result={integrity}/>}
      </>;
      break;
    case 7: {
      const results=evaluation.data;
      const falseNegatives=results?.models.find(model=>model.schema==="temporal-graph-v1")?.operational.falseNegatives;
      content=<>
        <Data loading={evaluation.isPending} error={evaluation.error} retry={evaluation.refetch}>{results&&<>
          <h3>Synthetic model evaluation · {results.panels.test.rows.toLocaleString()} held-out payments</h3>
          <Table columns={["Model","Accuracy","Precision","Recall","F1","ROC-AUC"]}>
            {results.models.map(model=><tr key={model.schema}><td>{model.schema==="temporal-graph-v1"?"Graph-enhanced forest":"Transaction-only forest"}</td>
              {["accuracy","precision","recall","f1","rocAuc"].map(metric=><td key={metric}>
                {(model.operational[metric as "accuracy"]*100).toFixed(1)}%</td>)}</tr>)}
          </Table>
          <p>Graph features describe patterns between accounts. In this experiment they helped identify more labeled suspicious payments.
            The graph model still missed {falseNegatives} of {results.panels.test.suspicious} labeled suspicious payments at {(cutoff??6000).toLocaleString()}.
            These are synthetic research results.</p>
        </>}</Data>
        <div className="guide-summary"><h3>Demonstration summary</h3><dl>
          {normalReady&&<div><dt>Normal payment · <Pill value={normal.data!.payment!.status}/></dt><dd><CopyId value={terminalRef(normal.data)!}/></dd></div>}
          {alert&&<div><dt>Suspicious payment · Hold recorded</dt><dd><CopyId value={alert.holdTransactionId}/></dd></div>}
          {reviewReady&&reviewRows.map(item=><div key={item.transactionId}><dt>{bank(item.reviewerMSP)} approval</dt><dd><CopyId value={item.transactionId}/></dd></div>)}
          {rejected&&<div><dt>Rejected payment</dt><dd><CopyId value={terminalRef(rejection.data)!}/></dd></div>}
          {originalVerified&&integrity&&<div><dt>Original report verified · Modified copy mismatched</dt><dd><CopyId value={integrity.transactionId}/></dd></div>}
        </dl></div>
        {finished?<Notice kind="success">Demonstration complete.</Notice>:<button className="primary" disabled={!results||!normalReady||!alert||!reviewReady||!rejected||!originalVerified}
          onClick={()=>setFinished(true)}>Finish demonstration</button>}
      </>;
      break;
    }
  }
  return <main className="guide-main">
    <div className="guide-identity"><div><strong>{bank(actor.msp)} · {roleLabel(actor.role)}</strong><p>{permits[actor.role]}</p></div>
      <div className="guide-identity-actions">{resumed&&<button onClick={()=>{setResumed(false);heading.current?.focus();}}>Resume demonstration</button>}
        <button disabled={!!starting} onClick={()=>setRestart(true)}><RotateCcw size={15}/> Restart demonstration</button></div></div>
    <div className="guide-stage"><header className="guide-progress"><div><span><ShieldCheck size={19}/> Live synthetic demo</span><strong>Step {step+1} of {steps.length}</strong></div>
      <ol aria-label="Demonstration progress">{steps.map(([title],i)=><li key={title} title={title} aria-current={i===step?"step":undefined}
        className={i<step?"passed":i===step?"current":""}><span>{i+1}</span><span className="sr-only">{title}</span></li>)}</ol>
    </header><section className="guide-content" aria-labelledby="guided-step-title">
      <div className="guide-title"><h1 ref={heading} tabIndex={-1} id="guided-step-title">{steps[step][0]}</h1><p>{steps[step][1]}</p></div>
      {error&&<Notice kind="error">{error}</Notice>}
      {content}
    </section><footer className="guide-footer">
      <button disabled={step===0||!!starting} onClick={()=>go(step-1)}><ArrowLeft size={16}/> Previous</button>
      {step<7?<button className="primary" disabled={!allowedNext||!!starting} onClick={()=>go(step+1)}>Next <ChevronRight size={17}/></button>:
        <a href="#/overview" className="button">Return to Advanced Dashboard <ArrowRight size={15}/></a>}
    </footer></div>
    {restart&&<Modal title="Restart demonstration?" close={()=>setRestart(false)}><div className="dialog-form">
      <p>A fresh run starts at system verification. Existing payments and ledger records are kept.</p><div className="actions">
        <button onClick={()=>setRestart(false)}>Cancel</button><button className="primary" onClick={()=>{
          if(save(initialProgress)){
            void cache.resetQueries({queryKey:["/demo/health"],exact:true});
            setRestart(false);setError("");setIntegrity(undefined);setGraphOpen(false);setFinished(false);setResumed(false);window.scrollTo(0,0);
          }
        }}>Start fresh</button>
      </div></div></Modal>}
  </main>;
}
