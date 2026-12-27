import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { AlertCircle, ArrowLeft, ArrowRight, Check, Copy, Inbox, X } from "lucide-react";
import { label, short } from "./format";

export function Pill({value}:{value:string}){
  const tone=["SETTLED","VERIFIED","VALID","APPROVE","Online","Up"].includes(value)?"green":
    ["REJECTED","REJECT","MISMATCH","FAILED","CONFLICT","Unavailable","Down"].includes(value)?"red":
    ["HOLD","AWAITING_ASSESSMENTS","SUBMITTED","PENDING","AWAITING_COMMIT","Degraded","UNKNOWN"].includes(value)?"amber":"slate";
  return <span className={"pill "+tone}><i/>{label(value)}</span>;
}
export function Panel({title,actions,children,className=""}:{title:string;actions?:ReactNode;children:ReactNode;className?:string}){
  return <section className={"panel "+className}><header className="panel-head"><h2>{title}</h2>{actions}</header>{children}</section>;
}
export function Empty({message="No records match the current view."}:{message?:string}){
  return <div className="empty"><Inbox size={21}/><p>{message}</p></div>;
}
export function Notice({children,kind="info"}:{children:ReactNode;kind?:string}){
  return <div className={"notice "+kind} role={kind==="error"?"alert":"status"}><AlertCircle size={17}/><div>{children}</div></div>;
}
export function Data({loading,error,retry,children}:{loading:boolean;error:Error|null;retry:()=>unknown;children:ReactNode}){
  if(loading) return <div className="skeleton" aria-label="Loading records" role="status"><i/><i/><i/></div>;
  if(error) return <Notice kind="error">{error.message} <button className="link" onClick={()=>retry()}>Retry</button></Notice>;
  return children;
}
export function CopyId({value,full=false}:{value:string;full?:boolean}){
  const [state,setState]=useState("Copy");
  return <span className="copy"><code title={value}>{full?value:short(value)}</code>
    <button type="button" title={state} aria-label={state+" identifier"} onClick={async()=>{
      try{await navigator.clipboard.writeText(value);setState("Copied");}catch{setState("Clipboard unavailable");}
    }}>{state==="Copied"?<Check size={14}/>:<Copy size={14}/>}</button></span>;
}
export function Pager({offset,next,onPage}:{offset:number;next:number|null;onPage:(value:number)=>void}){
  return <div className="pager"><button disabled={!offset} onClick={()=>onPage(Math.max(0,offset-25))}><ArrowLeft size={15}/> Previous</button>
    <span>Page {Math.floor(offset/25)+1}</span><button disabled={next===null} onClick={()=>next!==null&&onPage(next)}>Next <ArrowRight size={15}/></button></div>;
}
export function Table({columns,children}:{columns:string[];children:ReactNode}){
  return <div className="table-scroll" tabIndex={0} aria-label="Scrollable data table"><table><thead><tr>{columns.map((c)=><th key={c} scope="col">{c}</th>)}</tr></thead><tbody>{children}</tbody></table></div>;
}
export function Modal({title,close,children}:{title:string;close:()=>void;children:ReactNode}){
  const dialog=useRef<HTMLDialogElement>(null);
  useEffect(()=>{const el=dialog.current;el?.showModal();return ()=>el?.close();},[]);
  return <dialog ref={dialog} onCancel={(e)=>{e.preventDefault();close();}} aria-labelledby="dialog-title">
    <header><h2 id="dialog-title">{title}</h2><button className="icon-button" aria-label="Close dialog" onClick={close}><X size={19}/></button></header>{children}
  </dialog>;
}
export function DateFields({from,to,set}:{from:string;to:string;set:(from:string,to:string)=>void}){
  return <><label>From (UTC)<input type="date" value={from} onChange={(e)=>set(e.target.value,to)}/></label>
    <label>Before (UTC)<input type="date" value={to} onChange={(e)=>set(from,e.target.value)}/></label></>;
}
