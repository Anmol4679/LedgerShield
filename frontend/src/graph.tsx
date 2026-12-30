import { useEffect,useMemo,useRef,useState } from "react";
import { ArrowUpRight, Focus, Minus, Network, Plus, RotateCcw, Search } from "lucide-react";
import cytoscape from "cytoscape";
import type { Core,ElementDefinition } from "cytoscape";
import { z } from "zod";
import { useRead,queryString } from "./api";
import { edge, payment } from "./contracts";
import type { Edge, Payment } from "./contracts";
import { bank,date,dayParam,rupees,short } from "./format";
import { Data,DateFields,Empty,Notice,Panel,Pill } from "./ui";

const historic=z.object({items:z.array(edge),cutoff:z.object({blockNumber:z.string(),transactionPosition:z.number()})});
const current=z.object({items:z.array(edge),truncated:z.boolean()});
type Selection={kind:"node"|"edge";id:string};
export function FlowGraph({edges,selected,setSelected,candidate,path,proposal}:{edges:Edge[];selected:Selection|null;
  setSelected:(s:Selection|null)=>void;candidate?:string;path:string[];proposal?:Payment}){
  const mount=useRef<HTMLDivElement>(null),graph=useRef<Core|null>(null);
  function fit(){
    const cy=graph.current;
    if(!cy)return;
    cy.fit(undefined,55);
    if(cy.zoom()>1.55){cy.zoom(1.55);cy.center();}
  }
  const elements=useMemo(()=>{
    const nodes=new Map<string,ElementDefinition>();
    edges.forEach(e=>{
      for(const [id,msp] of [[e.senderAccountId,e.senderMSP],[e.receiverAccountId,e.receiverMSP]])nodes.set(id,{data:{id,msp,label:id.length>21?id.slice(0,6)+"…"+id.slice(-10):id}});
    });
    if(proposal){
      for(const [id,msp,label] of [[proposal.senderAccountId,proposal.senderMSP,"Sender · "+bank(proposal.senderMSP)],
        [proposal.receiverAccountId,proposal.receiverMSP,"Receiver · "+bank(proposal.receiverMSP)]]) {
        nodes.set(id,{classes:"demo-endpoint",data:{id,msp,label}});
      }
    }
    const settled = edges.map(e=>({data:{id:"edge:"+e.paymentId,label:rupees(e.amountPaise),source:e.senderAccountId,target:e.receiverAccountId}}));
    const proposed = proposal ? [{classes:"demo-proposal",data:{id:"edge:"+proposal.paymentId,label:"Candidate",
      source:proposal.senderAccountId,target:proposal.receiverAccountId}}] : [];
    return [...nodes.values(),...settled,...proposed];
  },[edges,proposal]);
  useEffect(()=>{
    if(!mount.current)return;
    const cy=cytoscape({container:mount.current,elements,layout:{name:"cose",animate:false,randomize:false,padding:40},
      minZoom:0.15,maxZoom:4,style:[
        {selector:"node",style:{"background-color":"#2670e7","border-color":"#86b2ff","border-width":2,"width":27,"height":27,label:"data(label)",
          color:"#37629a","font-size":10,"text-valign":"bottom","text-margin-y":7,"text-background-color":"#eef4ff","text-background-opacity":0.95,
          "text-background-padding":"2px"}},
        {selector:'node[msp="Org2MSP"]',style:{"background-color":"#0b9a83","border-color":"#9de9df",color:"#127364","text-background-color":"#e5f9f5"}},
        {selector:"edge",style:{"curve-style":"bezier","target-arrow-shape":"triangle","target-arrow-color":"#7893b5","line-color":"#7893b5",width:1.8}},
        {selector:".demo-endpoint",style:{"border-width":4,"border-color":"#234bbb","width":33,"height":33}},
        {selector:".demo-proposal",style:{"line-style":"dashed","line-color":"#b87811","target-arrow-color":"#b87811","width":3}},
        {selector:".path",style:{"line-color":"#2f72ee","target-arrow-color":"#2f72ee",width:3}},
        {selector:":selected",style:{"border-width":4,"border-color":"#ed9d2c","line-color":"#dd8b20","target-arrow-color":"#dd8b20"}},
      ]});
    graph.current=cy;
    fit();
    cy.on("tap","node",e=>setSelected({kind:"node",id:e.target.id()}));
    cy.on("tap","edge",e=>setSelected({kind:"edge",id:e.target.id().slice(5)}));
    cy.on("tap",e=>{if(e.target===cy)setSelected(null);});
    const observer=new ResizeObserver(()=>cy.resize());
    observer.observe(mount.current);
    return ()=>{observer.disconnect();cy.destroy();graph.current=null;};
  },[elements,setSelected]);
  useEffect(()=>{
    const cy=graph.current;if(!cy)return;
    cy.elements().unselect();if(!selected)return;
    const element=cy.getElementById(selected.kind==="node"?selected.id:"edge:"+selected.id);
    if(element.length)element.select();
  },[selected,elements]);
  useEffect(()=>{
    const cy=graph.current;if(!cy)return;
    cy.edges().removeClass("path");
    path.forEach(id=>cy.getElementById("edge:"+id).addClass("path"));
  },[path,elements]);
  return <div className="graph-viewport"><div className="graph-canvas" ref={mount} aria-label={candidate?"Historical graph for "+candidate:"Settled money-flow graph"}/>
    <div className="graph-tools"><button aria-label="Zoom in" onClick={()=>graph.current?.zoom(graph.current.zoom()*1.25)}><Plus size={17}/></button>
      <button aria-label="Zoom out" onClick={()=>graph.current?.zoom(graph.current.zoom()/1.25)}><Minus size={17}/></button>
      <button aria-label="Fit graph" onClick={fit}><Focus size={17}/></button>
      <button aria-label="Reset graph view" onClick={()=>{fit();setSelected(null);}}><RotateCcw size={17}/></button></div>
  </div>;
}
function neighborhood(edges:Edge[],root:string,depth:number){
  if(!root)return edges;
  let reached=new Set([root]);
  const included=new Map<string,Edge>();
  for(let step=0;step<depth;step++){
    const next=new Set(reached);
    for(const e of edges)if(reached.has(e.senderAccountId)||reached.has(e.receiverAccountId)){
      included.set(e.paymentId,e);next.add(e.senderAccountId);next.add(e.receiverAccountId);
    }
    reached=next;
  }
  return [...included.values()];
}
function directedPath(edges:Edge[],from:string,to:string){
  const queue=[{node:from,edges:[] as string[]}],seen=new Set([from]);
  for(const item of queue){
    if(item.node===to)return item.edges;
    if(item.edges.length===5)continue;
    for(const edge of edges)if(edge.senderAccountId===item.node&&!seen.has(edge.receiverAccountId)){
      seen.add(edge.receiverAccountId);
      queue.push({node:edge.receiverAccountId,edges:[...item.edges,edge.paymentId]});
    }
  }
  return [];
}
export function GraphPage({id}:{id?:string}){
  const [range,setRange]=useState({from:"",to:""}),[account,setAccount]=useState(""),[loadedAccount,setLoadedAccount]=useState("");
  const [term,setTerm]=useState(""),[selected,setSelected]=useState<Selection|null>(null),[hops,setHops]=useState(0);
  const [destination,setDestination]=useState(""),[checkedPath,setCheckedPath]=useState<{start:string;end:string}|null>(null);
  const h=useRead("/payments/"+id+"/graph",historic,{enabled:!!id});
  const candidate=useRead("/payments/"+id,payment,{enabled:!!id});
  const g=useRead("/graph/settled"+queryString({from:dayParam(range.from),to:dayParam(range.to),account:loadedAccount}),current,{enabled:!id});
  const active=id?h:g;
  const source=id?h.data?.items:g.data?.items;
  const shown=useMemo(()=>{
    const filtered=(source??[]).filter(e=>!id||((!range.from||e.settledAt.slice(0,10)>=range.from)&&(!range.to||e.settledAt.slice(0,10)<range.to)));
    return hops&&selected?.kind==="node"?neighborhood(filtered,selected.id,hops).slice(0,250):filtered.slice(0,250);
  },[source,id,range,hops,selected]);
  const path=useMemo(()=>checkedPath&&selected?.id===checkedPath.start?
    directedPath(shown,checkedPath.start,checkedPath.end):[],[shown,checkedPath,selected]);
  const matching=shown.find(e=>e.paymentId===selected?.id);
  const selectedEdges=selected?.kind==="node"?shown.filter(e=>e.senderAccountId===selected.id||e.receiverAccountId===selected.id):[];
  function find(){
    const needle=term.trim().toLowerCase();
    if(!needle){setSelected(null);return;}
    const match=shown.find(e=>e.paymentId.includes(needle));
    if(match){setSelected({kind:"edge",id:match.paymentId});return;}
    for(const e of shown)for(const node of [e.senderAccountId,e.receiverAccountId])if(node.includes(needle)){setSelected({kind:"node",id:node});return;}
    setSelected(null);
  }
  return <><div className="page-intro"><div><h1>Money Flow Explorer</h1><p>Explore individual, settled transfers and their directed account relationships.</p></div>
    {id&&<a className="button" href={"#/payments/"+id}>Payment details <ArrowUpRight size={15}/></a>}</div>
    {id&&<Notice>{h.data?"Reservation cutoff · block "+h.data.cutoff.blockNumber+" · transaction "+h.data.cutoff.transactionPosition:"Reservation-time view"}
      {candidate.data&&<> · candidate <Pill value={candidate.data.status}/></>}<br/>This view shows visible endpoint edges before the reservation. The model uses the authorized consortium history.</Notice>}
    <Panel title={id?"Reservation-time graph":"Settled payments graph"} actions={<span className="muted">{shown.length} visible edges</span>}>
      <div className="filters panel-pad">
        <DateFields from={range.from} to={range.to} set={(from,to)=>setRange({from,to})}/>
        {!id&&<form className="inline-form" onSubmit={e=>{e.preventDefault();setLoadedAccount(account.trim());setSelected(null);setHops(0);}}><label>Account filter<input value={account} onChange={e=>setAccount(e.target.value)} placeholder="Exact synthetic ID"/></label><button>Apply</button></form>}
        <form className="inline-form" onSubmit={e=>{e.preventDefault();find();}}><label>Find in graph<input value={term} onChange={e=>setTerm(e.target.value)} placeholder="Account or payment ID"/></label><button aria-label="Find in graph"><Search size={16}/></button></form>
        <label>Neighborhood<select value={hops} disabled={selected?.kind!=="node"} onChange={e=>setHops(Number(e.target.value))}><option value={0}>All visible edges</option><option value={1}>1 hop from account</option><option value={2}>2 hops from account</option><option value={3}>3 hops from account</option></select></label>
      </div>
      {((g.data?.truncated&&!id)||(source?.length??0)>250)&&<Notice kind="warn">This visualization shows up to 250 edges. Filter by dates or account to focus the view.</Notice>}
      <Data loading={active.isPending} error={active.error} retry={active.refetch}>{shown.length?
        <div className="graph-layout"><FlowGraph edges={shown} selected={selected} setSelected={setSelected} candidate={id} path={path}/>
        <aside className="graph-inspector"><h3>Graph inspection</h3>
          {matching?<><span className="meta">Settled transfer</span><strong>{rupees(matching.amountPaise)}</strong><p>{date(matching.settledAt)}</p>
            <code>{matching.senderAccountId}</code><span>↓</span><code>{matching.receiverAccountId}</code>
            <p>Block {matching.blockNumber} · Tx {matching.transactionPosition}</p><a className="link" href={"#/payments/"+matching.paymentId}>Open payment <ArrowUpRight size={14}/></a></>
            :selected?.kind==="node"?<><code>{selected.id}</code><p>{selectedEdges.length} visible adjacent transfers.</p>
              {selectedEdges.slice(0,10).map(e=><button key={e.paymentId} className="link" onClick={()=>setSelected({kind:"edge",id:e.paymentId})}>{short(e.paymentId)} · {rupees(e.amountPaise)}</button>)}</>
            :<><Network size={23}/><p>Select an account or transfer. Use the list below for keyboard access.</p></>}
          {selected?.kind==="node"&&<form className="graph-search" onSubmit={e=>{e.preventDefault();setCheckedPath({start:selected.id,end:destination.trim()});}}>
            <label>Directed path to account<input required value={destination} onChange={e=>setDestination(e.target.value)} placeholder="Exact account ID"/></label>
            <button>Find path · max 5 hops</button>
            {checkedPath?.start===selected.id&&<p role="status">{path.length?path.length+" linked settled transfers highlighted.":"No directed path within five hops in the visible edges."}</p>}
          </form>}
          <div className="graph-legend"><span><i className="blue-dot"/>{bank("Org1MSP")}</span><span><i className="green-dot"/>{bank("Org2MSP")}</span><span>→ Confirmed transfer</span></div>
        </aside></div>:<Empty message="No settled transfers match this view."/>}</Data>
      {shown.length>0&&<details className="panel-pad"><summary>Accessible transfer list</summary><ul className="edge-list">{shown.map(e=><li key={e.paymentId}>
        <button className="link" onClick={()=>setSelected({kind:"edge",id:e.paymentId})}>{e.paymentId} · {rupees(e.amountPaise)}</button>
      </li>)}</ul></details>}
    </Panel>
    <p className="meta">The graph shows observable relationships between accounts. It cannot trace particular units of fungible account balances.</p>
  </>;
}
