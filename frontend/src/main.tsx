import { lazy,StrictMode,Suspense,useEffect,useState } from "react";
import { createRoot } from "react-dom/client";
import { Activity, ArrowRight, Bell, Building2, ChevronRight, CircleHelp, FlaskConical, Gauge, GitBranch, Landmark, LayoutDashboard, ListChecks, LogOut, Menu, PanelLeftClose, ScanLine, SunMoon, Wallet } from "lucide-react";
import { useAuth,SessionProvider,useRead } from "./api";
import { ledger } from "./contracts";
import { bank,roleLabel } from "./format";
import { Notice,Pill } from "./ui";
import { Overview } from "./overview";
import { Accounts,NewPayment,Payments } from "./operations";
import { PaymentDetail } from "./payment-detail";
const GraphPage=lazy(()=>import("./graph").then(module=>({default:module.GraphPage})));
import { Alerts,Analytics,Health,LedgerExplorer } from "./audit";
import { LiveDemo } from "./demo";
import { GuidedDemo } from "./guided";
import "./style.css";

const groups=[
  {title:"Workspace",items:[["overview","Overview",LayoutDashboard],["accounts","Accounts",Wallet],["payments","Payments",Landmark]]},
  {title:"Investigation",items:[["graph","Money Flow Explorer",GitBranch],["alerts","Fraud Alerts",Bell],["review","Review Queue",ListChecks]]},
  {title:"Audit and research",items:[["ledger","Ledger Explorer",ScanLine],["analytics","ML Analytics",Gauge],["health","System Health",Activity]]},
  {title:"Demonstration",items:[["demo","Live Demo",FlaskConical]]},
] as const;
const brand=(name=true)=><div className="brand"><img src="/ledger.svg" alt="" width={39} height={39}/>{name&&<span>LedgerShield</span>}</div>;
function Login({theme,setTheme}:{theme:string;setTheme:(value:string)=>void}){
  const {login,expired}=useAuth();
  const [busy,setBusy]=useState(false),[error,setError]=useState("");
  return <main className="login"><div className="login-side">
    {brand()}<div className="login-title"><div className="login-graphic"><div/><div/><div/><img src="/ledger.svg" alt=""/></div>
      <h1>Interbank payment oversight</h1><p>Trace payment flows, verify bank assessments and review reserved funds on the shared Fabric ledger.</p></div>
    <div className="login-footer"><Landmark size={18}/> LedgerShield · Academic research prototype</div>
  </div><div className="login-content"><div className="login-theme"><Theme theme={theme} setTheme={setTheme}/></div><form className="login-form" onSubmit={async e=>{
    e.preventDefault();const element=e.currentTarget;setBusy(true);setError("");
    try{await login(String(new FormData(element).get("credential")));element.reset();}catch(err){setError((err as Error).message);}finally{setBusy(false);}
  }}><div className="mobile-brand">{brand()}</div><h2>Sign in</h2><p>Enter the access token issued for your bank and role.</p>
    {expired&&<Notice kind="warn">Your session is no longer valid. Sign in again.</Notice>}
    <label>Demo access token<input type="password" name="credential" required autoComplete="off" spellCheck={false} placeholder="Enter your access token"/></label>
    {error&&<Notice kind="error">{error}</Notice>}
    <button className="primary" disabled={busy}>{busy?"Validating credential…":"Sign in"} <ArrowRight size={17}/></button>
    <div className="login-help"><CircleHelp size={17}/><span>For joint review, sign in with each bank’s reviewer credential. Use the same tab to retain the guided demo progress.</span></div>
  </form></div></main>;
}
function Theme({theme,setTheme}:{theme:string;setTheme:(value:string)=>void}){
  return <label className="theme"><SunMoon size={17}/><span className="sr-only">Theme</span><select value={theme} onChange={e=>setTheme(e.target.value)}>
    <option value="system">System</option><option value="light">Light</option><option value="dark">Dark</option></select></label>;
}
function Shell({theme,setTheme}:{theme:string;setTheme:(value:string)=>void}){
  const {session,logout}=useAuth(), principal=session!.principal;
  const [location,setLocation]=useState(window.location.hash.slice(1)||"/guided");
  const [collapsed,setCollapsed]=useState(false),[mobile,setMobile]=useState(false);
  useEffect(()=>{const change=()=>{setLocation(window.location.hash.slice(1)||"/guided");setMobile(false);window.scrollTo(0,0);};
    window.addEventListener("hashchange",change);return()=>window.removeEventListener("hashchange",change);
  },[]);
  const [path,search]=location.split("?"),[,route="overview",id]=path.split("/");
  const health=useRead("/ledger/status",ledger,{enabled:route!=="guided",accept:[503],poll:20000});
  if(route==="guided") return <><header className="guide-top"><div>{brand()}</div>
    <nav aria-label="Application modes"><span aria-current="page">Guided Demo</span><a className="button" href="#/overview">Advanced Dashboard <ArrowRight size={15}/></a></nav>
    <Theme theme={theme} setTheme={setTheme}/><button type="button" className="icon-button" aria-label="Sign out" onClick={logout}><LogOut size={19}/></button>
  </header><GuidedDemo/></>;
  const routeOptions=groups.flatMap(group=>[...group.items]);
  const active=routeOptions.find(r=>r[0]===route)?.[1]??"Workspace";
  const allowed=(key:string)=>key==="review"?principal.role==="reviewer":key==="demo"?principal.org===1&&principal.role==="payment-operator":true;
  let page;
  if(!allowed(route)||(route==="payments"&&id==="new"&&principal.role!=="payment-operator")){
    page=<><h1>Access restricted</h1><Notice kind="warn">This route requires a different authenticated bank role.</Notice><a className="button" href="#/overview">Return to overview</a></>;
  }else switch(route){
    case "accounts": page=<Accounts key={path} id={id}/>;break;
    case "payments": page=id==="new"?<NewPayment/>:id?<PaymentDetail key={id} id={id}/>:<Payments/>;break;
    case "graph": page=<GraphPage key={path} id={id}/>;break;
    case "alerts": page=<Alerts/>;break;
    case "review": page=<Payments reviewOnly/>;break;
    case "ledger": page=<LedgerExplorer query={new URLSearchParams(search).get("q")??""}/>;break;
    case "analytics": page=<Analytics/>;break;
    case "health": page=<Health/>;break;
    case "demo": page=<LiveDemo/>;break;
    case "overview": page=<Overview/>;break;
    default: page=<><h1>Page unavailable</h1><a className="button" href="#/overview">Return to overview</a></>;
  }
  return <div className={"shell"+(collapsed?" collapsed":"")+(mobile?" mobile-open":"")}>
    <a href="#main-content" className="skip" onClick={e=>{e.preventDefault();document.getElementById("main-content")?.focus();}}>Skip to content</a>
    {mobile&&<button aria-label="Close navigation" className="sidebar-overlay" onClick={()=>setMobile(false)}/>}
    <aside className="sidebar"><div className="sidebar-head">{brand()}<button className="sidebar-toggle" title="Toggle sidebar" aria-label="Toggle sidebar" onClick={()=>setCollapsed(!collapsed)}><PanelLeftClose size={18}/></button></div>
      <div className="bank-context"><Building2 size={19}/><div><strong>{bank(principal.msp)}</strong><small>{principal.msp}</small></div></div>
      <nav aria-label="Main navigation"><div className="nav-group mode-link"><a href="#/guided"><FlaskConical size={17}/><b>Guided Demo</b></a></div>{groups.map(group=>{
        const items=group.items.filter(([key])=>allowed(key));
        return items.length?<div className="nav-group" key={group.title}><span>{group.title}</span>{items.map(([key,label,Icon])=>
          <a href={"#/"+key} key={key} title={label} className={route===key?"active":""} aria-current={route===key?"page":undefined}><Icon size={17}/><b>{label}</b></a>)}</div>:null;
      })}</nav>
      <div className="sidebar-footer"><div className="avatar">{principal.org===1?"A":"B"}</div><div><strong>{bank(principal.msp)}</strong><small>{roleLabel(principal.role)}</small></div></div>
    </aside>
    <div className="workspace"><header className="toolbar">
      <div className="toolbar-left"><button className="icon-button mobile-toggle" aria-label="Open navigation" onClick={()=>setMobile(true)}><Menu size={21}/></button>
        {collapsed&&<button className="icon-button expand-sidebar" aria-label="Expand sidebar" onClick={()=>setCollapsed(false)}><Menu size={19}/></button>}
        <nav className="breadcrumb" aria-label="Breadcrumb"><a href="#/overview">Advanced Dashboard</a><ChevronRight size={14}/><span>{active}</span>{id&&<><ChevronRight size={14}/><span>{id==="new"?"New":"Details"}</span></>}</nav>
      </div>
      <div className="toolbar-actions"><a className="service-indicator" href="#/health" aria-label="Fabric connectivity"><Pill value={health.data?.caughtUp===true?"Online":health.data?.caughtUp===false?"Degraded":"UNKNOWN"}/></a>
        <a className="icon-button" href="#/alerts" aria-label="Compliance alerts"><Bell size={19}/></a>
        <Theme theme={theme} setTheme={setTheme}/><button className="icon-button" aria-label="Sign out" title="Sign out" onClick={logout}><LogOut size={19}/></button>
      </div>
    </header>
    <main id="main-content" tabIndex={-1} className="main-content"><Suspense fallback={<div className="skeleton" aria-label="Loading screen" role="status"><i/><i/><i/></div>}>{page}</Suspense></main></div>
  </div>;
}
function App(){
  const {session}=useAuth();
  const [theme,setTheme]=useState(()=>localStorage.getItem("ls-theme")??"system");
  useEffect(()=>{const preference=window.matchMedia("(prefers-color-scheme: dark)");
    const apply=()=>{document.documentElement.dataset.theme=theme==="system"?(preference.matches?"dark":"light"):theme;};
    apply();localStorage.setItem("ls-theme",theme);preference.addEventListener("change",apply);return()=>preference.removeEventListener("change",apply);
  },[theme]);
  return session?<Shell theme={theme} setTheme={setTheme}/>:<Login theme={theme} setTheme={setTheme}/>;
}
createRoot(document.getElementById("root")!).render(<StrictMode><SessionProvider><App/></SessionProvider></StrictMode>);
