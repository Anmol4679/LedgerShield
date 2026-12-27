const formatter=new Intl.NumberFormat("en-IN");
export const bank=(id:string)=>id==="Org1MSP"?"Bank A":id==="Org2MSP"?"Bank B":id;
export const roleLabel=(role:string)=>({"payment-operator":"Payment operator","account-admin":"Account administrator","risk-assessor":"Risk assessor",reviewer:"Reviewer"})[role] ?? role;
export const labels:Record<string,string>={AWAITING_ASSESSMENTS:"Awaiting assessments",HOLD:"On hold",REJECTED:"Rejected",SETTLED:"Settled",
  VERIFIED:"Verified",AWAITING_COMMIT:"Awaiting commit",MISMATCH:"Mismatch",UNAVAILABLE:"Unavailable",VALID:"Valid commit",
  PREPARED:"Prepared",SUBMITTED:"Submitted",PENDING:"Pending",APPROVE:"Approved",REJECT:"Rejected",UNKNOWN:"Unknown"};
export const label=(name:string)=>labels[name] ?? name.replaceAll("_"," ").replace(/([a-z])([A-Z])/g,"$1 $2");
export function rupees(paise:string){
  const n=BigInt(paise);
  return "₹"+formatter.format(n/100n)+"."+(n%100n).toString().padStart(2,"0");
}
export function toPaise(input:string,allowZero=false){
  const raw=input.trim();
  if(!/^(0|[1-9]\d{0,13})(\.\d{1,2})?$/.test(raw)) throw new Error("Enter INR with up to two decimal places.");
  const [integer,decimal=""]=raw.split(".");
  const amount=BigInt(integer)*100n+BigInt(decimal.padEnd(2,"0"));
  if(amount>1000000000000000n || (!allowZero && amount===0n)) throw new Error("Enter an amount within the ledger limit.");
  return amount.toString();
}
export const date=(value:string|null|undefined)=>value?new Intl.DateTimeFormat("en-IN",{dateStyle:"medium",timeStyle:"short"}).format(new Date(value)):"—";
export const dayParam=(value:string)=>value?value+"T00:00:00Z":undefined;
export function short(id:string){return id.length>24?id.slice(0,11)+"…"+id.slice(-8):id;}
export function canReview(role:string,paymentStatus:string,hasDecision:boolean){return role==="reviewer" && paymentStatus==="HOLD" && !hasDecision;}
