import { Context, Contract, Transaction } from "fabric-contract-api";
import {
  availableBalance, BANKS, CURRENCY, parsePaise, PAYMENT_SCHEMA_VERSION, SCHEMA_VERSION, validateId,
} from "./model";
import type { Account, AccountView, BankMSP, Payment, ReviewDecision, RiskAssessment, TransactionMetadata } from "./model";
import {
  assessmentPolicy, HOLD_THRESHOLD, parseScore, paymentDigest, POLICY_VERSION, releaseReservation,
  reviewDecision, reviewerActorId, settleBalances, validateEvidence,
} from "./payment-policy";

const ROLE_ATTRIBUTE = "ledgershield.role";
const ROLES = ["account-admin", "payment-operator", "risk-assessor", "reviewer"] as const;
type Role = (typeof ROLES)[number];
type KeyType = "account" | "payment" | "riskAssessment" | "reviewDecision";

function authorize(ctx: Context, requiredRole?: Role): BankMSP {
  const msp = ctx.clientIdentity.getMSPID();
  if (msp !== "Org1MSP" && msp !== "Org2MSP") {
    throw new Error("FORBIDDEN: consortium identity required");
  }
  const role = ctx.clientIdentity.getAttributeValue(ROLE_ATTRIBUTE);
  if (!ROLES.some((allowed) => role === allowed) || (requiredRole && role !== requiredRole)) {
    throw new Error("FORBIDDEN: authorized application role required");
  }
  return msp;
}

function transactionMetadata(ctx: Context): TransactionMetadata {
  const { seconds, nanos } = ctx.stub.getTxTimestamp();
  // Preserve the proposal timestamp's nanoseconds without floating point arithmetic on amounts.
  const utc = new Date(Number(seconds.toString()) * 1_000).toISOString();
  const timestamp = `${utc.slice(0, -5)}.${String(nanos).padStart(9, "0")}Z`;
  return { timestamp, transactionId: ctx.stub.getTxID() };
}

function metadata(ctx: Context): Pick<Account, "createdAt" | "creationTransactionId" | "schemaVersion"> {
  const { timestamp, transactionId } = transactionMetadata(ctx);
  return { createdAt: timestamp, creationTransactionId: transactionId, schemaVersion: SCHEMA_VERSION };
}

function encode(value: object): Buffer {
  return Buffer.from(JSON.stringify(value), "utf8");
}

function decode<T>(value: Uint8Array): T {
  return JSON.parse(Buffer.from(value).toString("utf8")) as T;
}

function key(ctx: Context, type: KeyType, ...attributes: string[]): string {
  return ctx.stub.createCompositeKey(type, attributes);
}

async function readOptional<T>(ctx: Context, stateKey: string): Promise<T | undefined> {
  const value = await ctx.stub.getState(stateKey);
  return value.length ? decode<T>(value) : undefined;
}

async function read<T>(ctx: Context, type: KeyType, id: string): Promise<T> {
  const value = await readOptional<T>(ctx, key(ctx, type, id));
  if (value === undefined) throw new Error(`NOT_FOUND: ${type} does not exist`);
  return value;
}

async function list<T>(ctx: Context, type: KeyType): Promise<T[]> {
  const iterator = await ctx.stub.getStateByPartialCompositeKey(type, []);
  const records: T[] = [];
  try {
    for (;;) {
      const result = await iterator.next();
      if (result.value) records.push(decode<T>(result.value.value));
      if (result.done) return records;
    }
  } finally {
    await iterator.close();
  }
}

function accountView(account: Account): AccountView {
  return { ...account, availableBalancePaise: availableBalance(account).toString() };
}

function counterparty(payment: Payment, msp: BankMSP): BankMSP {
  if (msp !== payment.senderMSP && msp !== payment.receiverMSP) {
    throw new Error("FORBIDDEN: participating organization required");
  }
  if (payment.senderMSP === payment.receiverMSP) {
    throw new Error("DISTINCT_BANKS_REQUIRED: payment must have two participating banks");
  }
  return msp === payment.senderMSP ? payment.receiverMSP : payment.senderMSP;
}

async function organizationRecords<T>(ctx: Context, type: "riskAssessment" | "reviewDecision", payment: Payment) {
  const records: T[] = [];
  for (const msp of new Set([payment.senderMSP, payment.receiverMSP])) {
    const record = await readOptional<T>(ctx, key(ctx, type, payment.paymentId, msp));
    if (record !== undefined) records.push(record);
  }
  return records;
}

async function settle(ctx: Context, payment: Payment, settlement: NonNullable<Payment["settlement"]>): Promise<Payment> {
  const sender = await read<Account>(ctx, "account", payment.senderAccountId);
  const receiver = await read<Account>(ctx, "account", payment.receiverAccountId);
  const [debited, credited] = settleBalances(sender, receiver, payment.amountPaise);
  await ctx.stub.putState(key(ctx, "account", sender.accountId), encode(debited));
  await ctx.stub.putState(key(ctx, "account", receiver.accountId), encode(credited));
  return { ...payment, status: "SETTLED", settlement };
}

export class LedgerShieldContract extends Contract {
  @Transaction()
  async CreateAccount(ctx: Context, accountId: string, openingBalancePaise: string): Promise<AccountView> {
    const ownerMSP = authorize(ctx, "account-admin");
    validateId(accountId, "accountId");
    parsePaise(openingBalancePaise, "openingBalancePaise");

    const accountKey = key(ctx, "account", accountId);
    if ((await ctx.stub.getState(accountKey)).length) {
      throw new Error("DUPLICATE_ACCOUNT: account ID is already in use");
    }
    const account: Account = {
      accountId, ownerMSP, bankId: BANKS[ownerMSP], currency: CURRENCY,
      balancePaise: openingBalancePaise, reservedPaise: "0", ...metadata(ctx),
    };
    const view = accountView(account);
    await ctx.stub.putState(accountKey, encode(account));
    ctx.stub.setEvent("SyntheticAccountOpened", encode({ ...account, openingBalancePaise }));
    return view;
  }

  @Transaction(false)
  async GetAccount(ctx: Context, accountId: string): Promise<AccountView> {
    authorize(ctx);
    validateId(accountId, "accountId");
    return accountView(await read<Account>(ctx, "account", accountId));
  }

  @Transaction(false)
  async ListAccounts(ctx: Context): Promise<AccountView[]> {
    authorize(ctx);
    return (await list<Account>(ctx, "account")).map(accountView);
  }

  @Transaction()
  async InitiatePayment(
    ctx: Context, paymentId: string, senderAccountId: string, receiverAccountId: string, amountPaise: string,
  ): Promise<Payment> {
    const msp = authorize(ctx, "payment-operator");
    validateId(paymentId, "paymentId");
    validateId(senderAccountId, "senderAccountId");
    validateId(receiverAccountId, "receiverAccountId");
    const amount = parsePaise(amountPaise, "amountPaise", false);
    if (senderAccountId === receiverAccountId) throw new Error("SELF_TRANSFER: use distinct accounts");

    const paymentKey = key(ctx, "payment", paymentId);
    if ((await ctx.stub.getState(paymentKey)).length) {
      throw new Error("DUPLICATE_PAYMENT: payment ID is already in use");
    }

    const sender = await read<Account>(ctx, "account", senderAccountId);
    if (sender.ownerMSP !== msp) throw new Error("FORBIDDEN: sender account belongs to another bank");
    const receiver = await read<Account>(ctx, "account", receiverAccountId);
    if (sender.ownerMSP === receiver.ownerMSP) {
      throw new Error("DISTINCT_BANKS_REQUIRED: payment must have two participating banks");
    }
    if (amount > availableBalance(sender)) throw new Error("INSUFFICIENT_FUNDS: available balance is too low");

    const payment: Payment = {
      paymentId, senderAccountId, receiverAccountId, senderMSP: sender.ownerMSP,
      receiverMSP: receiver.ownerMSP, amountPaise, currency: CURRENCY,
      status: "AWAITING_ASSESSMENTS", ...metadata(ctx), schemaVersion: PAYMENT_SCHEMA_VERSION,
      assessmentPolicyVersion: POLICY_VERSION,
    };
    const updatedSender = { ...sender, reservedPaise: (BigInt(sender.reservedPaise) + amount).toString() };
    await ctx.stub.putState(key(ctx, "account", senderAccountId), encode(updatedSender));
    await ctx.stub.putState(paymentKey, encode(payment));
    ctx.stub.setEvent("PaymentReserved", encode(payment));
    return payment;
  }

  @Transaction(false)
  async GetPayment(ctx: Context, paymentId: string): Promise<Payment> {
    authorize(ctx);
    validateId(paymentId, "paymentId");
    return read<Payment>(ctx, "payment", paymentId);
  }

  @Transaction(false)
  async ListPayments(ctx: Context): Promise<Payment[]> {
    authorize(ctx);
    return list<Payment>(ctx, "payment");
  }

  @Transaction()
  async SubmitRiskAssessment(
    ctx: Context, paymentId: string, paymentCreationTransactionId: string, score: string,
    modelVersion: string, modelDigest: string, reportHash: string,
  ): Promise<Payment> {
    const assessorMSP = authorize(ctx, "risk-assessor");
    validateId(paymentId, "paymentId");
    const payment = await read<Payment>(ctx, "payment", paymentId);
    const otherMSP = counterparty(payment, assessorMSP);
    if (payment.status !== "AWAITING_ASSESSMENTS") {
      throw new Error("INVALID_PAYMENT_STATE: assessments require AWAITING_ASSESSMENTS");
    }
    if (payment.creationTransactionId !== paymentCreationTransactionId) {
      throw new Error("PAYMENT_BINDING_MISMATCH: incorrect payment creation transaction");
    }
    const assessmentPolicyVersion = assessmentPolicy(payment);
    const assessmentScore = parseScore(score);
    validateEvidence(modelVersion, modelDigest, reportHash);

    const assessmentKey = key(ctx, "riskAssessment", paymentId, assessorMSP);
    if (await readOptional<RiskAssessment>(ctx, assessmentKey)) {
      throw new Error("DUPLICATE_ASSESSMENT: organization has already assessed the payment");
    }
    // Reading both slots makes competing proposals conflict instead of missing the second assessment.
    const other = await readOptional<RiskAssessment>(ctx, key(ctx, "riskAssessment", paymentId, otherMSP));
    const tx = transactionMetadata(ctx);
    const assessment: RiskAssessment = {
      paymentId, paymentCreationTransactionId, paymentDigest: paymentDigest(payment), score: assessmentScore,
      modelVersion, modelDigest, reportHash, assessorMSP, assessmentPolicyVersion, ...tx,
    };
    let next: Payment = { ...payment, schemaVersion: PAYMENT_SCHEMA_VERSION, assessmentPolicyVersion };
    let event = "RiskAssessmentRecorded";
    if (other) {
      if (assessmentScore >= HOLD_THRESHOLD || other.score >= HOLD_THRESHOLD) {
        next = { ...next, status: "HOLD" };
        event = "PaymentHeld";
      } else {
        next = await settle(ctx, next, { ...tx, method: "RISK_POLICY" });
        event = "PaymentSettled";
      }
    }
    await ctx.stub.putState(assessmentKey, encode(assessment));
    await ctx.stub.putState(key(ctx, "payment", paymentId), encode(next));
    ctx.stub.setEvent(event, encode({ ...next, ...tx, assessment }));
    return next;
  }

  @Transaction(false)
  async GetRiskAssessments(ctx: Context, paymentId: string): Promise<RiskAssessment[]> {
    authorize(ctx);
    validateId(paymentId, "paymentId");
    return organizationRecords<RiskAssessment>(ctx, "riskAssessment", await read<Payment>(ctx, "payment", paymentId));
  }

  @Transaction()
  async SubmitReviewDecision(ctx: Context, paymentId: string, decision: string, reasonCode: string): Promise<Payment> {
    const reviewerMSP = authorize(ctx, "reviewer");
    validateId(paymentId, "paymentId");
    const payment = await read<Payment>(ctx, "payment", paymentId);
    const otherMSP = counterparty(payment, reviewerMSP);
    if (payment.status !== "HOLD") throw new Error("INVALID_PAYMENT_STATE: reviews require HOLD");
    const selected = reviewDecision(decision, reasonCode);
    const reviewKey = key(ctx, "reviewDecision", paymentId, reviewerMSP);
    if (await readOptional<ReviewDecision>(ctx, reviewKey)) {
      throw new Error("DUPLICATE_REVIEW: organization has already reviewed the payment");
    }
    const other = await readOptional<ReviewDecision>(ctx, key(ctx, "reviewDecision", paymentId, otherMSP));
    const tx = transactionMetadata(ctx);
    const review: ReviewDecision = {
      paymentId, paymentCreationTransactionId: payment.creationTransactionId, reviewerMSP,
      actorId: reviewerActorId(reviewerMSP, ctx.clientIdentity.getID()), decision: selected, reasonCode, ...tx,
    };
    let next = payment;
    let event = "ReviewRecorded";
    if (selected === "REJECT") {
      const sender = await read<Account>(ctx, "account", payment.senderAccountId);
      const released = releaseReservation(sender, parsePaise(payment.amountPaise, "amountPaise", false));
      await ctx.stub.putState(key(ctx, "account", sender.accountId), encode(released));
      next = { ...payment, status: "REJECTED", rejection: { ...tx, reviewerMSP, reasonCode } };
      event = "PaymentRejected";
    } else if (other?.decision === "APPROVE") {
      next = await settle(ctx, payment, { ...tx, method: "DUAL_BANK_REVIEW" });
      event = "PaymentSettled";
    }
    await ctx.stub.putState(reviewKey, encode(review));
    await ctx.stub.putState(key(ctx, "payment", paymentId), encode(next));
    ctx.stub.setEvent(event, encode({ ...next, ...tx, review }));
    return next;
  }

  @Transaction(false)
  async GetReviewDecisions(ctx: Context, paymentId: string): Promise<ReviewDecision[]> {
    authorize(ctx);
    validateId(paymentId, "paymentId");
    return organizationRecords<ReviewDecision>(ctx, "reviewDecision", await read<Payment>(ctx, "payment", paymentId));
  }
}
