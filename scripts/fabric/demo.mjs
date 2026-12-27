import { connectBank, fixturePrefix } from "./gateway.mjs";

const clients = [];
async function open(org, role) {
  const bank = await connectBank(org, role);
  clients.push(bank);
  return bank;
}

try {
  const bankA = await open(1, "account-admin");
  const bankB = await open(2, "account-admin");
  const operator = await open(1, "payment-operator");
  const prefix = fixturePrefix("demo");
  const sender = `${prefix}-a`;
  const receiver = `${prefix}-b`;
  const accounts = [
    (await bankA.submit("CreateAccount", sender, "100000")).record,
    (await bankB.submit("CreateAccount", receiver, "25000")).record,
  ];
  if (!process.argv.includes("--accounts-only")) {
    const { record: payment, status } = await operator.submit("InitiatePayment", `${prefix}-pay`, sender, receiver, "30000");
    const after = [await bankA.evaluate("GetAccount", sender), await bankB.evaluate("GetAccount", receiver)];
    console.log(JSON.stringify({ before: accounts, after, payment, validatedBlock: status.blockNumber.toString() }, null, 2));
  } else {
    console.log(JSON.stringify({ accounts }, null, 2));
  }
} finally {
  for (const client of clients) client.close();
}
