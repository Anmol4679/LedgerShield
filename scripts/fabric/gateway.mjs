import { createPrivateKey, randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import grpc from "@grpc/grpc-js";
import { connect, signers, StatusCode } from "@hyperledger/fabric-gateway";

export const CHANNEL = "ledgershield";
export const CHAINCODE = "ledgershield";
export const fabricSamplesDir = process.env.FABRIC_SAMPLES_DIR ?? join(homedir(), "projects/fabric-dev/fabric-samples");

export const decode = (bytes) => JSON.parse(Buffer.from(bytes).toString("utf8"));
export const fixturePrefix = (scope) => `syn-${scope}-${randomUUID().replaceAll("-", "").slice(0, 16)}`;

async function onlyFile(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = entries.filter((entry) => entry.isFile());
  if (files.length !== 1) throw new Error(`Expected exactly one identity file in ${directory}`);
  return readFile(join(directory, files[0].name));
}

export async function connectBank(org, role) {
  if (![1, 2].includes(org) || !["account-admin", "payment-operator", "risk-assessor", "reviewer"].includes(role)) {
    throw new Error("Select a configured organization and application role");
  }
  const identities = process.env.LEDGERSHIELD_IDENTITY_DIR ??
    fileURLToPath(new URL("../../.fabric/identities/", import.meta.url));
  return connectMember(org, join(identities, `ledgershield-org${org}-${role}`, "msp"));
}

export async function connectMember(org, mspDir) {
  if (![1, 2].includes(org)) throw new Error("Select a configured organization");
  const peerName = `peer0.org${org}.example.com`;
  const endpoint = process.env[`LEDGERSHIELD_ORG${org}_PEER_ENDPOINT`] ?? (org === 1 ? "localhost:7051" : "localhost:9051");
  const mspID = `Org${org}MSP`;
  const tlsPath = join(fabricSamplesDir, "test-network", "organizations", "peerOrganizations",
    `org${org}.example.com`, "peers", peerName, "tls", "ca.crt");
  const [tls, credentials, key] = await Promise.all([
    readFile(tlsPath), onlyFile(join(mspDir, "signcerts")), onlyFile(join(mspDir, "keystore")),
  ]);

  const signer = signers.newPrivateKeySigner(createPrivateKey(key));
  const client = new grpc.Client(endpoint, grpc.credentials.createSsl(tls), {
    "grpc.ssl_target_name_override": peerName,
  });
  const gateway = connect({
    client,
    identity: { mspId: mspID, credentials },
    signer,
    evaluateOptions: () => ({ deadline: Date.now() + 15_000 }),
    endorseOptions: () => ({ deadline: Date.now() + 60_000 }),
    submitOptions: () => ({ deadline: Date.now() + 15_000 }),
    commitStatusOptions: () => ({ deadline: Date.now() + 30_000 }),
    chaincodeEventsOptions: () => ({ deadline: Date.now() + 15_000 }),
    filteredBlockEventsOptions: () => ({ deadline: Date.now() + 15_000 }),
  });
  const network = gateway.getNetwork(CHANNEL);
  const contract = network.getContract(CHAINCODE);

  return {
    mspID, network, contract,
    async evaluate(name, ...args) {
      const proposal = contract.newProposal(name, { arguments: args, endorsingOrganizations: [mspID] });
      return decode(await proposal.evaluate());
    },
    async submit(name, ...args) {
      const proposal = contract.newProposal(name, { arguments: args });
      const tx = await proposal.endorse();
      const commit = await tx.submit();
      const status = await commit.getStatus();
      if (!status.successful || status.code !== StatusCode.VALID) {
        throw new Error(`Transaction ${status.transactionId} was invalid (${status.code})`);
      }
      return { record: decode(tx.getResult()), status };
    },
    async observeCommit(status) {
      const blocks = await network.getFilteredBlockEvents({ startBlock: status.blockNumber });
      try {
        for await (const block of blocks) {
          if (BigInt(block.getNumber()) !== status.blockNumber) break;
          const tx = block.getFilteredTransactionsList().find((entry) => entry.getTxid() === status.transactionId);
          if (tx?.getTxValidationCode() === status.code) return;
          break;
        }
        throw new Error(`Peer did not report the expected validation code for ${status.transactionId}`);
      } finally {
        blocks.close();
      }
    },
    close() {
      gateway.close();
      client.close();
    },
  };
}
