import { Context, Contract, Transaction } from "fabric-contract-api";
import {
  availableBalance, BANKS, CURRENCY, parsePaise, SCHEMA_VERSION, validateId,
} from "./model";
import type { Account, AccountView, BankMSP, Payment } from "./model";

const ROLE_ATTRIBUTE = "ledgershield.role";
const ROLES = ["account-admin", "payment-operator", "risk-assessor", "reviewer"] as const;
type Role = (typeof ROLES)[number];
type KeyType = "account" | "payment";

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

function metadata(ctx: Context): Pick<Account, "createdAt" | "creationTransactionId" | "schemaVersion"> {
  const { seconds, nanos } = ctx.stub.getTxTimestamp();
  // Preserve the proposal timestamp's nanoseconds without floating point arithmetic on amounts.
  const utc = new Date(Number(seconds.toString()) * 1_000).toISOString();
  const createdAt = `${utc.slice(0, -5)}.${String(nanos).padStart(9, "0")}Z`;
  return { createdAt, creationTransactionId: ctx.stub.getTxID(), schemaVersion: SCHEMA_VERSION };
}

function encode(value: object): Buffer {
  return Buffer.from(JSON.stringify(value), "utf8");
}

function decode<T>(value: Uint8Array): T {
  return JSON.parse(Buffer.from(value).toString("utf8")) as T;
}

function key(ctx: Context, type: KeyType, id: string): string {
  return ctx.stub.createCompositeKey(type, [id]);
}

async function read<T>(ctx: Context, type: KeyType, id: string): Promise<T> {
  const value = await ctx.stub.getState(key(ctx, type, id));
  if (!value.length) throw new Error(`NOT_FOUND: ${type} does not exist`);
  return decode<T>(value);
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
    if (amount > availableBalance(sender)) throw new Error("INSUFFICIENT_FUNDS: available balance is too low");

    const payment: Payment = {
      paymentId, senderAccountId, receiverAccountId, senderMSP: sender.ownerMSP,
      receiverMSP: receiver.ownerMSP, amountPaise, currency: CURRENCY,
      status: "AWAITING_ASSESSMENTS", ...metadata(ctx),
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
}
