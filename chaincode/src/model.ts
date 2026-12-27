export const CURRENCY = "INR";
export const SCHEMA_VERSION = 1;
export const PAYMENT_SCHEMA_VERSION = 2;
export const MAX_PAISE = 1_000_000_000_000_000n;

export const BANKS = {
  Org1MSP: "BANK_A",
  Org2MSP: "BANK_B",
} as const;

export type BankMSP = keyof typeof BANKS;

export interface Account {
  accountId: string;
  ownerMSP: BankMSP;
  bankId: (typeof BANKS)[BankMSP];
  currency: typeof CURRENCY;
  balancePaise: string;
  reservedPaise: string;
  createdAt: string;
  creationTransactionId: string;
  schemaVersion: typeof SCHEMA_VERSION;
}

export type AccountView = Account & { availableBalancePaise: string };

export type PaymentStatus = "AWAITING_ASSESSMENTS" | "HOLD" | "SETTLED" | "REJECTED";

export interface TransactionMetadata {
  transactionId: string;
  timestamp: string;
}

export interface Payment {
  paymentId: string;
  senderAccountId: string;
  receiverAccountId: string;
  senderMSP: BankMSP;
  receiverMSP: BankMSP;
  amountPaise: string;
  currency: typeof CURRENCY;
  status: PaymentStatus;
  createdAt: string;
  creationTransactionId: string;
  schemaVersion: typeof SCHEMA_VERSION | typeof PAYMENT_SCHEMA_VERSION;
  assessmentPolicyVersion?: string;
  settlement?: TransactionMetadata & { method: "RISK_POLICY" | "DUAL_BANK_REVIEW" };
  rejection?: TransactionMetadata & { reviewerMSP: BankMSP; reasonCode: string };
}

export interface RiskAssessment extends TransactionMetadata {
  paymentId: string;
  paymentCreationTransactionId: string;
  paymentDigest: string;
  score: number;
  modelVersion: string;
  modelDigest: string;
  reportHash: string;
  assessorMSP: BankMSP;
  assessmentPolicyVersion: string;
}

export interface ReviewDecision extends TransactionMetadata {
  paymentId: string;
  paymentCreationTransactionId: string;
  reviewerMSP: BankMSP;
  actorId: string;
  decision: "APPROVE" | "REJECT";
  reasonCode: string;
}

export function validateId(id: string, field: string): void {
  if (typeof id !== "string" || !/^syn-[a-z0-9](?:[a-z0-9-]{0,58}[a-z0-9])?(?![\s\S])/.test(id)) {
    throw new Error(`INVALID_IDENTIFIER: ${field} must be a 5–64 character synthetic ID`);
  }
}

export function parsePaise(value: string, field: string, allowZero = true): bigint {
  if (typeof value !== "string" || !/^(?:0|[1-9][0-9]{0,15})(?![\s\S])/.test(value)) {
    throw new Error(`INVALID_AMOUNT: ${field} must be a canonical unsigned paise string`);
  }
  const amount = BigInt(value);
  if (amount > MAX_PAISE || (!allowZero && amount === 0n)) {
    throw new Error(`INVALID_AMOUNT: ${field} exceeds its allowed range`);
  }
  return amount;
}

export function availableBalance(account: Account): bigint {
  const balance = parsePaise(account.balancePaise, "balancePaise");
  const reserved = parsePaise(account.reservedPaise, "reservedPaise");
  if (reserved > balance) {
    throw new Error("INVALID_ACCOUNT_STATE: reservation exceeds balance");
  }
  return balance - reserved;
}
