import { createContext, useContext, useState } from "react";
import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { z } from "zod";
import { principal } from "./contracts";
import type { Principal } from "./contracts";

export class ApiError extends Error {
  constructor(readonly status:number, readonly code:string, message:string, readonly transactionId?:string, readonly outcome?:string){super(message);}
}
type RequestOptions = {body?:object; key?:string; signal?:AbortSignal; accept?:number[]};
export async function request<T>(token:string,path:string,schema:z.ZodType<T>,options:RequestOptions={}):Promise<T> {
  const {body,key,signal,accept=[]}=options;
  const response=await fetch("/api"+path,{signal,redirect:"error",method:body?"POST":"GET",
    headers:{Authorization:"Bearer "+token,...(body?{"Content-Type":"application/json"}:{}),...(key?{"Idempotency-Key":key}:{})},
    body:body?JSON.stringify(body):undefined});
  const parsed=await response.json().catch(()=>null);
  if(!response.ok && !accept.includes(response.status)) {
    throw new ApiError(response.status,parsed?.error?.code ?? parsed?.code ?? "REQUEST_FAILED",
      parsed?.error?.message ?? parsed?.code?.replaceAll("_"," ") ?? "The service could not complete this request.",
      typeof parsed?.transactionId==="string"?parsed.transactionId:undefined,
      typeof parsed?.outcome==="string"?parsed.outcome:undefined);
  }
  const result=schema.safeParse(parsed);
  if(!result.success) throw new ApiError(502,"INVALID_RESPONSE","LedgerShield returned an unexpected response.");
  return result.data;
}
export const queryString=(values:Record<string,string|number|undefined>)=>{
  const search=new URLSearchParams();
  Object.entries(values).forEach(([key,value])=>{if(value !== undefined && value !== "") search.set(key,String(value));});
  return search.size?"?"+search:"";
};
const Auth=createContext<{session:{token:string;principal:Principal}|null;login:(token:string)=>Promise<void>;logout:()=>void;expired:boolean;cache:QueryClient} | null>(null);
export function SessionProvider({children}:{children:ReactNode}){
  const [session,setSession]=useState<{token:string;principal:Principal}|null>(null);
  const [expired,setExpired]=useState(false);
  const [cache]=useState(()=>new QueryClient({defaultOptions:{queries:{staleTime:4000,refetchOnWindowFocus:false,retry:0}}}));
  function logout(){cache.clear();setSession(null);setExpired(false);}
  async function login(raw:string){
    const token=raw.trim();
    if(!/^[a-f0-9]{64}$/.test(token)) throw new Error("Enter a valid 64-character demo access token.");
    const data=await request(token,"/session",z.object({principal}));
    cache.clear();setExpired(false);setSession({token,principal:data.principal});
  }
  function expire(){setExpired(true);setSession(null);cache.clear();}
  return <Auth.Provider value={{session,login,logout,expired,cache}}>
    <QueryClientProvider client={cache}><Expired.Provider value={expire}>{children}</Expired.Provider></QueryClientProvider>
  </Auth.Provider>;
}
const Expired=createContext<()=>void>(()=>{});
export function useAuth(){return useContext(Auth)!;}
export function useApi(){
  const {session}=useAuth(), expire=useContext(Expired);
  return async <T,>(path:string,schema:z.ZodType<T>,options?:RequestOptions)=>{
    try{return await request(session!.token,path,schema,options);}
    catch(err){if(err instanceof ApiError && err.status===401) expire();throw err;}
  };
}
export function useRead<T>(path:string,schema:z.ZodType<T>,options:{enabled?:boolean;poll?:number;errorPoll?:number;accept?:number[]}={}){
  const api=useApi();
  return useQuery({queryKey:[path],enabled:options.enabled,queryFn:({signal})=>api(path,schema,{signal,accept:options.accept}),
    refetchInterval:options.poll?(query)=>query.state.status==="error"?(options.errorPoll??30000):options.poll!:false});
}
