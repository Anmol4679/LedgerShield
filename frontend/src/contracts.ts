import { z } from "zod";

export const org = z.enum(["Org1MSP","Org2MSP"]);
export const role = z.enum(["account-admin","payment-operator","risk-assessor","reviewer"]);
export const principal = z.object({name:z.string(),org:z.union([z.literal(1),z.literal(2)]),msp:org,role});
export const status = z.enum(["AWAITING_ASSESSMENTS","HOLD","SETTLED","REJECTED"]);
const text = z.string(), whole = text.regex(/^\d+$/), number = z.number(), score = number.int().min(0).max(10000);
export const hash = text.regex(/^[a-f0-9]{64}$/);
export const syntheticId = /^syn-[a-z0-9](?:[a-z0-9-]{0,58}[a-z0-9])?$/;
export const page = <T extends z.ZodType>(item:T) => z.object({items:z.array(item),
  page:z.object({offset:number,limit:number,nextOffset:number.nullable()})});
export const list = <T extends z.ZodType>(item:T) => z.object({items:z.array(item)});
export const account = z.object({accountId:text,ownerMSP:org,balancePaise:whole,reservedPaise:whole,availableBalancePaise:whole,
  createdAt:text,creationTransactionId:hash});
const stamp = {transactionId:hash,timestamp:text};
export const payment = z.object({paymentId:text,senderAccountId:text,receiverAccountId:text,senderMSP:org,receiverMSP:org,
  amountPaise:whole,createdAt:text,creationTransactionId:hash,status,assessmentPolicyVersion:text.optional(),
  settlement:z.object({...stamp,method:text}).optional(),rejection:z.object({...stamp,reviewerMSP:org,reasonCode:text}).optional()});
const position = {blockNumber:whole,transactionPosition:number};
export const assessment = z.object({ ...stamp,...position,assessorMSP:org,score,modelVersion:text,modelDigest:hash,
  reportHash:hash,assessmentPolicyVersion:text});
export const review = z.object({ ...stamp,...position,reviewerMSP:org,decision:z.enum(["APPROVE","REJECT"]),reasonCode:text});
export const event = z.object({...stamp,...position,eventPosition:number,event:text,recordId:text.optional(),paymentId:text.nullable().optional(),
  validation:z.literal("VALID").optional()});
export const edge = z.object({...position,paymentId:text,senderAccountId:text,receiverAccountId:text,senderMSP:org,receiverMSP:org,
  amountPaise:whole,settledAt:text});
export const report = z.object({msp:org,state:text,verification:z.enum(["VERIFIED","MISMATCH","UNAVAILABLE","AWAITING_COMMIT"]),
  canonical:text.optional(),reportHash:hash.optional(),onChainReportHash:hash.nullable(),assessmentTransactionId:hash.nullish(),
  contextDigest:hash.optional(),observedIndicators:z.array(text).optional(),errorCode:text.nullable(),
  featureValues:z.record(text,number).nullish(),featureMs:number.optional(),predictionMs:number.optional(),inferenceMs:number.optional(),contextMs:number.optional(),
  endToEndMs:z.union([text,number]).nullable(),report:z.object({score,featureSchemaVersion:text,modelVersion:text,modelDigest:hash,
    cutoff:z.object(position)}).optional()});
export const alert = z.object({paymentId:text,status,openedAt:text,holdBlock:whole,holdTransactionId:hash,
  resolutionTransactionId:hash.nullable(),policyVersion:text.nullable().optional(),senderAccountId:text,receiverAccountId:text,
  riskScores:z.object({Org1MSP:score.optional(),Org2MSP:score.optional()}),
  mlAssessments:z.array(z.object({bank:org,state:text,modelVersion:text,reportHash:hash,observedIndicators:z.array(text)}))});
export const overview = z.object({byStatus:z.array(z.object({status,count:whole,amountPaise:whole})),openAlerts:whole,
  activity:z.array(z.object({date:text,count:whole,settled:whole})),recent:z.array(payment),suspicious:z.array(payment),
  participation:z.array(z.object({bank:org,count:whole})),risk:z.array(z.object({source:z.enum(["manual","ml"]),bucket:number,count:whole}))});
export const ledger = z.object({postgres:text,fabricGateway:text,channel:text,ledgerHeight:whole.nullable(),nextBlock:whole.nullable(),
  lastProcessedBlock:whole.nullable(),lastProcessedAt:text.nullable(),lagBlocks:whole.nullable(),caughtUp:z.boolean().nullable()});
export const dependencies = z.object({observedAt:text,channel:text,express:text,peers:z.array(z.object({bank:org,status:text,height:whole.nullable()})),
  chaincode:z.object({version:text,sequence:number}).nullable(),
  ml:z.object({status:text,available:z.boolean(),modelVersion:text.optional(),modelDigest:hash.optional(),featureSchemaVersion:text.optional()}),
  worker:z.object({jobs:z.array(z.object({state:text,count:number})),worker:z.object({heartbeat:text,last_result:text}).nullable(),
    waitingForIndex:number}).nullable()});
export const metrics = z.object({dataset:z.object({generatorVersion:text,datasetSha256:hash,config:z.record(text,number)}),trainingSeed:number,
  panels:z.record(text,z.object({rows:number,suspicious:number,normal:number})),
  models:z.array(z.object({schema:text,operational:z.object({accuracy:number,precision:number,recall:number,f1:number,
    averagePrecision:number,rocAuc:number,confusionMatrix:z.array(z.array(number)),falseNegatives:number,falsePositives:number,threshold:number})})),
  graphImpurityImportance:z.record(text,number),charts:z.array(text)});
export const submission = z.object({transactionId:hash,outcome:z.enum(["VALID","UNKNOWN"]),projection:z.enum(["INDEXED","AWAITING_INDEXING"]).optional()});
export const demoResult = z.object({id:text,a:text,b:text,tx:hash,amount:whole,scenario:text,matchedPreflight:z.boolean(),
  bootstrapPayments:z.array(text),before:z.array(z.tuple([whole,whole]))});
export type Org=z.infer<typeof org>;
export type Principal=z.infer<typeof principal>;
export type Account=z.infer<typeof account>;
export type Payment=z.infer<typeof payment>;
export type Status=z.infer<typeof status>;
export type Edge=z.infer<typeof edge>;
export type Report=z.infer<typeof report>;
export type DemoResult=z.infer<typeof demoResult>;
