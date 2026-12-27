import { useState } from "react";
import { Activity, ArrowDownLeft, ArrowRight, ArrowUpRight, BadgeCheck, CircleDollarSign, Clock3, List, ShieldAlert } from "lucide-react";
import { useRead, queryString } from "./api";
import { overview, ledger } from "./contracts";
import type { Payment } from "./contracts";
import { bank,date,dayParam,rupees,short } from "./format";
import { Data,DateFields,Empty,Panel,Pill,Table } from "./ui";

const count=(text:string)=>BigInt(text).toLocaleString("en-IN");
export function PaymentRows({items}:{items:Payment[]}){
  return items.length?<Table columns={["Payment","Account route","Amount","Status","Reserved at"]}>{items.map(p=><tr key={p.paymentId}>
    <td><a className="table-link" href={"#/payments/"+p.paymentId} title={p.paymentId}>{short(p.paymentId)} <ArrowUpRight size={13}/></a></td>
    <td className="route-cell"><span>{bank(p.senderMSP)}</span><ArrowRight size={14}/><span>{bank(p.receiverMSP)}</span></td>
    <td className="number">{rupees(p.amountPaise)}</td><td><Pill value={p.status}/></td><td className="nowrap">{date(p.createdAt)}</td>
  </tr>)}</Table>:<Empty message="No authorized payments match the selected filters."/>;
}
function Trend({data}:{data:{date:string;count:string;settled:string}[]}){
  const width=680,height=175,max=Math.max(...data.map(x=>Number(x.count)),1);
  const timestamps=data.map(({date})=>Date.parse(date.length>10?date.replace(" ","T")+":00Z":date+"T00:00:00Z"));
  const elapsed=timestamps.at(-1)!-timestamps[0];
  const coords=(field:"count"|"settled")=>data.map((item,i)=>[
    44+(elapsed?(timestamps[i]-timestamps[0])*(width-65)/elapsed:(width-65)/2),
    height-18-Number(item[field])*(height-35)/max,
  ]);
  const points=coords("count"),settled=coords("settled");
  const singleDate=data.every(item=>item.date.slice(0,10)===data[0].date.slice(0,10));
  return <div className="trend"><div className="chart-legend"><span><i className="blue-dot"/>Reserved</span><span><i className="green-dot"/>Currently settled</span></div>
    <svg viewBox={"0 0 "+width+" 207"} role="img" aria-label="Payment activity by reservation time in UTC">
      {[0,1,2,3].map(i=>{const y=height-18-i*(height-35)/3;return <g key={i}><line x1="44" y1={y} x2={width-10} y2={y} className="grid-line"/>
        <text x="37" y={y+4} textAnchor="end">{Math.round(max*i/3)}</text></g>;})}
      <polygon points={[[points[0][0],height-18],...points,[points.at(-1)![0],height-18]].map(v=>v.join(",")).join(" ")} className="chart-fill"/>
      <polyline points={points.map(v=>v.join(",")).join(" ")} className="chart-blue"/>
      <polyline points={settled.map(v=>v.join(",")).join(" ")} className="chart-green"/>
      {settled.map(([x,y],i)=><circle key={data[i].date} cx={x} cy={y} r={3} className="chart-settled-point"/>) }
      {points.map(([x,y],i)=><g key={data[i].date}><circle cx={x} cy={y} r={data.length<25?4:2.6} className="chart-point"><title>{data[i].date} · {data[i].count} reserved · {data[i].settled} settled</title></circle>
        {(i===0||i===data.length-1|| (data.length<7 && x-points[0][0]>65 && points.at(-1)![0]-x>65))&&<text x={x} y="183" textAnchor="middle">{singleDate&&data[i].date.length>10?data[i].date.slice(11):data[i].date.slice(5,10)}</text>}</g>)}
    </svg></div>;
}
export function Overview(){
  const [range,setRange]=useState({from:"",to:""});
  const view=useRead("/dashboard/activity"+queryString({from:dayParam(range.from),to:dayParam(range.to)}),overview,{poll:20000});
  const freshness=useRead("/ledger/status",ledger,{poll:20000,accept:[503]});
  const data=view.data;
  const total=data?.byStatus.reduce((a,b)=>a+BigInt(b.count),0n) ?? 0n;
  const statuses=["SETTLED","AWAITING_ASSESSMENTS","HOLD","REJECTED"] as const;
  const tiles=[
    {title:"Visible payments",value:total.toString(),icon:List,tone:"blue",note:"Reservations in selected dates"},
    {title:"Settled",value:data?.byStatus.find(x=>x.status==="SETTLED")?.count ?? "0",icon:BadgeCheck,tone:"green",note:"Validated Fabric settlements"},
    {title:"Awaiting assessments",value:data?.byStatus.find(x=>x.status==="AWAITING_ASSESSMENTS")?.count ?? "0",icon:Clock3,tone:"amber",note:"Funds reserved"},
    {title:"On hold",value:data?.byStatus.find(x=>x.status==="HOLD")?.count ?? "0",icon:ShieldAlert,tone:"amber",note:"Awaiting bank review"},
    {title:"Rejected",value:data?.byStatus.find(x=>x.status==="REJECTED")?.count ?? "0",icon:ArrowDownLeft,tone:"red",note:"Reservations released"},
    {title:"Settled volume",value:rupees(data?.byStatus.find(x=>x.status==="SETTLED")?.amountPaise ?? "0"),icon:CircleDollarSign,tone:"blue",note:"INR across settled payments"},
  ];
  return <>
    <div className="page-intro"><div><h1>Overview</h1><p>Payment activity, compliance exposure and committed ledger state.</p></div>
      <div className="filters"><DateFields from={range.from} to={range.to} set={(from,to)=>setRange({from,to})}/>
        {(range.from||range.to)&&<button onClick={()=>setRange({from:"",to:""})}>Clear</button>}</div></div>
    <Data loading={view.isPending} error={view.error} retry={view.refetch}>{data&&<>
      <div className="stats">{tiles.map(({title,value,icon:Icon,tone,note})=><article className="stat" key={title}><div className="stat-top">
        <span>{title}</span><span className={"metric-icon "+tone}><Icon size={17}/></span></div><strong>{value.startsWith("₹")?value:count(value)}</strong><small>{note}</small>
      </article>)}</div>
      <div className="split main-charts"><Panel title="Transaction activity" actions={<span className="muted">By reservation date</span>}>
        {data.activity.length?<Trend data={data.activity}/>:<Empty message="No activity in this date range."/>}
      </Panel><Panel title="Payment status" actions={<span className="muted">{count(total.toString())} payments</span>}>
        <div className="distribution" aria-label="Status distribution">{statuses.map((state,i)=>{
          const n=data.byStatus.find(x=>x.status===state)?.count ?? "0";
          return <div className="distribution-row" key={state}><Pill value={state}/><span>{count(n)}</span>
            <div className="bar-track"><i className={"bar-"+i} style={{width:total?Number(BigInt(n)*10000n/total)/100+"%":"0%"}}/></div></div>;
        })}</div>
      </Panel></div>
      <div className="split"><Panel title="Recent Fabric-confirmed activity" actions={<a href="#/payments" className="link">All payments <ArrowRight size={14}/></a>}>
        <PaymentRows items={data.recent}/></Panel>
      <Panel title="Compliance watch" actions={<a className="link" href="#/alerts">View alerts <ArrowRight size={14}/></a>}>
        <div className="watch"><div className="watch-summary"><ShieldAlert size={20}/><div><strong>{count(data.openAlerts)}</strong> open compliance alerts</div></div>
          {!data.suspicious.length?<Empty message="No committed holds in this date range."/>:data.suspicious.map(p=><a href={"#/payments/"+p.paymentId} key={p.paymentId}>
            <span title={p.paymentId}>{short(p.paymentId)}<small>{rupees(p.amountPaise)}</small></span><Pill value={p.status}/></a>)}</div></Panel></div>
      <div className="split"><Panel title="Risk score distribution" actions={<span className="muted">Per bank attestation</span>}>
        {data.risk.length?<div className="risk-chart"><div className="chart-legend"><span><i className="blue-dot"/>ML reports</span><span><i className="gray-dot"/>Manual / historical</span></div>
          <div className="histogram">{Array.from({length:10},(_,i)=>{
            const max=Math.max(1,...data.risk.map(r=>Number(r.count)));
            return <div key={i}><div className="hist-bars">{(["ml","manual"] as const).map(source=>{
              const n=data.risk.find(r=>r.source===source&&r.bucket===i*10)?.count ?? "0";
              return <i key={source} className={source} style={{height:Number(n)*100/max+"%"}} title={i*10+" · "+source+" · "+n}/>;
            })}</div><small>{i*10}</small></div>;})}</div></div>:<Empty message="Risk assessments are unavailable for this selection."/>}
      </Panel><Panel title="Bank participation" actions={<span className="muted">By sending organization</span>}>
        <div className="distribution">{data.participation.length?data.participation.map(x=><div className="kv" key={x.bank}><span>{bank(x.bank)}</span><strong>{count(x.count)}</strong></div>):<Empty/>}</div>
      </Panel></div>
    </>}</Data>
    <div className="freshness"><Activity size={16}/><span>Fabric projection</span>
      <Pill value={freshness.data?.caughtUp===true?"Online":freshness.data?.caughtUp===false?"Degraded":"UNKNOWN"}/>
      <span>{freshness.data?.lagBlocks != null?freshness.data.lagBlocks+" blocks behind":"Lag unavailable"}</span>
      <span>{freshness.data?.lastProcessedAt?"Last indexed "+date(freshness.data.lastProcessedAt):"Checkpoint unavailable"}</span>
      <a href="#/health">System health</a>
    </div>
  </>;
}
