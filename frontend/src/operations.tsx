import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { ArrowLeft, ArrowRight, Plus, Search } from "lucide-react";
import { queryString,useApi,useAuth,useRead,ApiError } from "./api";
import { account,page,payment,status,submission,syntheticId } from "./contracts";
import type { Account,Status } from "./contracts";
import { bank,date,dayParam,label,rupees,toPaise } from "./format";
import { CopyId,Data,DateFields,Empty,Modal,Notice,Pager,Panel,Pill,Table } from "./ui";
import { PaymentRows } from "./overview";

type Intent = {key:string;body:object;path:string};
export function useWrite(){
  const api=useApi(),{cache}=useAuth();
  const [intent,setIntent]=useState<Intent|null>(null);
  const [busy,setBusy]=useState(false);
  const [feedback,setFeedback]=useState<{message:string;tx?:string;ambiguous?:boolean;error?:boolean}>();
  async function execute(value:Intent){
    setBusy(true);setIntent(value);
    try {
      const result=await api(value.path,submission,{body:value.body,key:value.key});
      if(result.outcome==="UNKNOWN"){
        setFeedback({message:"Submission outcome unknown. Reconcile the original request before trying again.",tx:result.transactionId,ambiguous:true});
      }else{
        setIntent(null);
        setFeedback({message:result.projection==="AWAITING_INDEXING"?"Fabric committed. Awaiting indexing.":"Fabric validated and indexed the commit.",tx:result.transactionId});
        void cache.invalidateQueries();
      }
      return result;
    }catch(error){
      const ambiguous=!(error instanceof ApiError)||[502,503,504].includes(error.status);
      const prefix=error instanceof ApiError&&error.outcome==="INVALID"?"Fabric invalidated the commit. ":
        error instanceof ApiError&&error.outcome==="REJECTED"?"Fabric rejected the proposal. ":"";
      setFeedback({message:prefix+(error instanceof Error?error.message:"Request unavailable.")+
        (ambiguous?" Reconcile the original request before trying again.":""),
        tx:error instanceof ApiError?error.transactionId:undefined,ambiguous,error:true});
      if(!ambiguous)setIntent(null);
    }finally{setBusy(false);}
  }
  const action=intent&&feedback?.ambiguous?<button type="button" disabled={busy} onClick={()=>void execute(intent)}>Reconcile submission</button>:null;
  const message=feedback&&<Notice kind={feedback.error?"error":feedback.ambiguous?"warn":"success"}>{feedback.message}
    {feedback.tx&&<div><CopyId value={feedback.tx}/></div>}{action}</Notice>;
  return {execute,busy,message,unresolved:!!intent,feedback};
}
const heading=(title:string,subtitle:string,action?:React.ReactNode)=><div className="page-intro"><div><h1>{title}</h1><p>{subtitle}</p></div>{action}</div>;

export function Accounts({id}:{id?:string}){
  const {session}=useAuth();
  const [q,setQ]=useState(""),[offset,setOffset]=useState(0),[open,setOpen]=useState(false);
  const records=useRead("/accounts"+queryString({q:q.trim(),offset}),page(account),{enabled:!id,poll:15000});
  const selected=useRead("/accounts/"+id,account,{enabled:!!id,poll:8000});
  const history=useRead("/payments"+queryString({q:id,limit:25}),page(payment),{enabled:!!id,poll:12000});
  const write=useWrite();
  const submit=(e:FormEvent<HTMLFormElement>)=>{
    e.preventDefault();
    const form=new FormData(e.currentTarget),accountId=String(form.get("account"));
    try{
      if(!syntheticId.test(accountId))throw new Error("Enter a synthetic ID beginning with syn-.");
      const openingBalancePaise=toPaise(String(form.get("balance")),true);
      setFormError("");
      void write.execute({key:crypto.randomUUID(),path:"/accounts",body:{accountId,openingBalancePaise}}).then(r=>{if(r?.outcome==="VALID")setOpen(false);});
    }catch(err){setFormError((err as Error).message);}
  };
  const [formError,setFormError]=useState("");
  const a=selected.data;
  if(id)return <>{heading("Account detail","Projected balances from validated Fabric state.",<a className="button" href="#/accounts"><ArrowLeft size={16}/> Accounts</a>)}
    <Data loading={selected.isPending} error={selected.error} retry={selected.refetch}>{a&&<>
      <Panel title={a.accountId} actions={<Pill value={bank(a.ownerMSP)}/> }><div className="funds"><div><span>Settled balance</span><strong>{rupees(a.balancePaise)}</strong></div>
        <div><span>Reserved balance</span><strong>{rupees(a.reservedPaise)}</strong></div><div><span>Available balance</span><strong>{rupees(a.availableBalancePaise)}</strong></div></div>
        <div className="panel-pad meta">Opened {date(a.createdAt)} · Fabric <CopyId value={a.creationTransactionId}/></div></Panel>
      <Panel title="Recent incoming and outgoing payments"><Data loading={history.isPending} error={history.error} retry={history.refetch}>
        <PaymentRows items={history.data?.items.filter(p=>p.senderAccountId===id||p.receiverAccountId===id)??[]}/></Data></Panel>
    </>}</Data>
  </>;
  return <>{heading("Accounts","Synthetic accounts owned by "+bank(session!.principal.msp)+".",
    session!.principal.role==="account-admin"?<button className="primary" onClick={()=>setOpen(true)}><Plus size={17}/> Create account</button>:undefined)}
    {write.message&&!open&&write.message}
    <Panel title="Account directory"><div className="filters panel-pad"><label>Search account ID<div className="input-icon"><Search size={16}/><input value={q} maxLength={64} onChange={e=>{setQ(e.target.value);setOffset(0);}} placeholder="Search synthetic accounts"/></div></label></div>
      <Data loading={records.isPending} error={records.error} retry={records.refetch}>{records.data&&<>
        {records.data.items.length?<Table columns={["Account ID","Organization","Settled","Reserved","Available","Opened"]}>
        {records.data.items.map(x=><tr key={x.accountId}><td><a className="table-link" href={"#/accounts/"+x.accountId}>{x.accountId}</a></td>
          <td>{bank(x.ownerMSP)}</td><td>{rupees(x.balancePaise)}</td><td>{rupees(x.reservedPaise)}</td><td>{rupees(x.availableBalancePaise)}</td><td>{date(x.createdAt)}</td></tr>)}
        </Table>:<Empty/>}<Pager offset={offset} next={records.data.page.nextOffset} onPage={setOffset}/></>}</Data>
    </Panel>
    {open&&<Modal title="Create synthetic account" close={()=>setOpen(false)}><form className="dialog-form" onSubmit={submit}>
      <label>Synthetic account ID<input required name="account" placeholder="syn-branch-demo" maxLength={64}/></label>
      <label>Opening balance in INR<input required name="balance" inputMode="decimal" placeholder="0.00"/></label>
      {formError&&<Notice kind="error">{formError}</Notice>}{write.message}
      <div className="actions"><button type="button" onClick={()=>setOpen(false)}>Close</button><button className="primary" disabled={write.busy||write.unresolved}>Create on Fabric</button></div>
    </form></Modal>}
  </>;
}
export function Payments({reviewOnly=false}:{reviewOnly?:boolean}){
  const {session}=useAuth(),[q,setQ]=useState(""),[state,setState]=useState<Status|"">(""),[offset,setOffset]=useState(0);
  const [direction,setDirection]=useState(""),[sender,setSender]=useState(""),[sort,setSort]=useState("newest");
  const [range,setRange]=useState({from:"",to:""});
  const records=useRead("/payments"+queryString({q:q.trim(),offset,status:reviewOnly?"HOLD":state,direction,sender,sort,from:dayParam(range.from),to:dayParam(range.to)}),page(payment),{poll:10000});
  return <>{heading(reviewOnly?"Review queue":"Payments",reviewOnly?"Committed holds awaiting decisions from the participating banks.":"Search and inspect payments visible to your bank.",
    session!.principal.role==="payment-operator"&&!reviewOnly?<a className="button primary" href="#/payments/new"><Plus size={17}/> New payment</a>:undefined)}
    <Panel title={reviewOnly?"Held payments":"Transaction explorer"}><div className="filters panel-pad">
      <label>Search payment or account<input value={q} maxLength={64} placeholder="Synthetic ID" onChange={e=>{setQ(e.target.value);setOffset(0);}}/></label>
      {!reviewOnly&&<label>Status<select value={state} onChange={e=>{setState(e.target.value as Status|"");setOffset(0);}}><option value="">All statuses</option>{status.options.map(x=><option value={x} key={x}>{label(x)}</option>)}</select></label>}
      <label>Direction<select value={direction} onChange={e=>{setDirection(e.target.value);setOffset(0);}}><option value="">Any direction</option><option value="outgoing">Outgoing</option><option value="incoming">Incoming</option></select></label>
      <label>Sending bank<select value={sender} onChange={e=>{setSender(e.target.value);setOffset(0);}}><option value="">Both banks</option><option value="Org1MSP">Bank A</option><option value="Org2MSP">Bank B</option></select></label>
      <label>Order<select value={sort} onChange={e=>{setSort(e.target.value);setOffset(0);}}><option value="newest">Newest first</option><option value="oldest">Oldest first</option><option value="amount">Highest amount</option></select></label>
      <DateFields from={range.from} to={range.to} set={(from,to)=>{setRange({from,to});setOffset(0);}}/>
    </div><Data loading={records.isPending} error={records.error} retry={records.refetch}>{records.data&&<><PaymentRows items={records.data.items}/>
      <Pager offset={offset} next={records.data.page.nextOffset} onPage={setOffset}/></>}</Data></Panel>
  </>;
}
export function NewPayment(){
  const {session}=useAuth();
  const [senderId,setSenderId]=useState(""),[receiverId,setReceiverId]=useState(""),[input,setInput]=useState(""),[error,setError]=useState("");
  const [proposed,setProposed]=useState<{sender:Account;amount:string;id:string}|null>(null);
  const [indexedId,setIndexedId]=useState("");
  const write=useWrite();
  const sender=useRead("/accounts/"+senderId,account,{enabled:syntheticId.test(senderId),poll:12000});
  const lookup=useRead("/accounts?limit=100",page(account));
  const indexing=useRead("/payments/"+indexedId,payment,{enabled:!!indexedId&&!write.unresolved,poll:2200,errorPoll:4000});
  useEffect(()=>{
    if(indexing.data?.paymentId&&indexing.data.paymentId===indexedId){
      window.location.hash="/payments/"+indexedId;
    }
  },[indexedId,indexing.data]);
  function confirm(e:FormEvent){
    e.preventDefault();
    try {
      const amount=toPaise(input);
      if(!sender.data||sender.isError||sender.data.accountId!==senderId) throw new Error("Select or enter an account owned by your bank.");
      if(!syntheticId.test(receiverId)||senderId===receiverId) throw new Error("Enter a different synthetic receiver account ID.");
      if(BigInt(amount)>BigInt(sender.data.availableBalancePaise)) throw new Error("Amount exceeds the available balance.");
      setError("");setProposed({sender:sender.data,amount,id:"syn-ml-"+crypto.randomUUID()});
    }catch(err){setError((err as Error).message);}
  }
  return <>{heading("New payment","Reserve INR on Fabric and request both bank assessments.",<a href="#/payments" className="button"><ArrowLeft size={16}/> Payments</a>)}
    <Panel title="Payment instructions" className="narrow"><form className="dialog-form" onSubmit={confirm}>
      <label>Sender account<input list="owned-accounts" value={senderId} onChange={e=>setSenderId(e.target.value.trim())} maxLength={64} required placeholder="Select or enter a synthetic ID"/>
        <datalist id="owned-accounts">{lookup.data?.items.map(x=><option key={x.accountId} value={x.accountId}/>)}</datalist></label>
      {sender.data&&<div className="kv"><span>{bank(sender.data.ownerMSP)} available balance</span><strong>{rupees(sender.data.availableBalancePaise)}</strong></div>}
      {sender.isError&&senderId&&<p className="muted">{sender.error.message}</p>}
      <label>Receiver account <small>{bank(session!.principal.org===1?"Org2MSP":"Org1MSP")}</small><input value={receiverId} maxLength={64} onChange={e=>setReceiverId(e.target.value.trim())} required placeholder="syn-…"/></label>
      <label>Amount in INR<input inputMode="decimal" value={input} onChange={e=>setInput(e.target.value)} placeholder="200.00" required/></label>
      {error&&<Notice kind="error">{error}</Notice>}{!proposed&&write.message}
      {indexedId&&<a className="button primary" href={"#/payments/"+indexedId}>Track payment <ArrowRight size={15}/></a>}
      {!indexedId&&<div className="actions"><button className="primary" disabled={write.busy||write.unresolved}>Review payment <ArrowRight size={15}/></button></div>}
    </form></Panel>
    {proposed&&<Modal title="Confirm payment reservation" close={()=>!write.busy&&setProposed(null)}>
      <div className="dialog-form"><div className="kv"><span>Amount</span><strong>{rupees(proposed.amount)}</strong></div>
      <div className="kv"><span>Sender</span><code>{proposed.sender.accountId}</code></div><div className="kv"><span>Receiver</span><code>{receiverId}</code></div>
      <p>Funds are reserved after Fabric validates the commit. Both bank assessments are required before settlement or review.</p>
      {write.message}<div className="actions"><button onClick={()=>setProposed(null)} disabled={write.busy}>Close</button><button className="primary" disabled={write.busy||write.unresolved}
        onClick={async()=>{
          const result=await write.execute({key:crypto.randomUUID(),path:"/payments",body:{paymentId:proposed.id,senderAccountId:proposed.sender.accountId,receiverAccountId:receiverId,amountPaise:proposed.amount,assessmentMode:"ml"}});
          if(result?.outcome==="VALID"){
            setIndexedId(proposed.id);setProposed(null);
            if(result.projection==="INDEXED")window.location.hash="/payments/"+proposed.id;
          }
          else if(result?.outcome==="UNKNOWN") setIndexedId(proposed.id);
        }}>{write.busy?"Confirming Fabric commit…":"Reserve payment"}</button></div>
      </div></Modal>}
  </>;
}
