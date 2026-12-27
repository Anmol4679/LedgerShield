import { join } from "node:path";
import { common, peer } from "@hyperledger/fabric-protos";
import { connectBank, connectMember, fabricSamplesDir } from "../../scripts/fabric/gateway.mjs";
import type { BankConnection } from "../../scripts/fabric/gateway.mjs";
import { CHANNEL } from "./database.js";

export { connectBank };
export type { BankConnection };

export function connectReader() {
  const org = process.env.LS_INDEXER_ORG ?? "1";
  if (org !== "1" && org !== "2") throw new Error("Invalid indexer organization");
  const domain = `org${org}.example.com`;
  const identity = process.env.LS_INDEXER_MSP_DIR ?? join(fabricSamplesDir,
    "test-network/organizations/peerOrganizations", domain, "users", `User1@${domain}`, "msp");
  return connectMember(Number(org), identity);
}

export function blockNumber(value: number): bigint {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error("Fabric protobuf block number is outside the exact SDK range");
  return BigInt(value);
}

export async function ledgerHeight(connection: BankConnection): Promise<bigint> {
  return (await ledgerHead(connection)).height;
}

export async function ledgerHead(connection: BankConnection) {
  const response = await connection.network.getContract("qscc").evaluateTransaction("GetChainInfo", CHANNEL);
  const info = common.BlockchainInfo.deserializeBinary(response);
  return { height: blockNumber(info.getHeight()), hash: Buffer.from(info.getCurrentblockhash_asU8()).toString("hex") };
}

export async function transactionValidation(connection: BankConnection, txId: string): Promise<number> {
  const response = await connection.network.getContract("qscc").evaluateTransaction("GetTransactionByID", CHANNEL, txId);
  const processed = peer.ProcessedTransaction.deserializeBinary(response);
  const envelope = processed.getTransactionenvelope();
  const header = envelope && common.Payload.deserializeBinary(envelope.getPayload_asU8()).getHeader();
  if (!header) throw new Error("Missing Fabric transaction provenance");
  const provenance = common.ChannelHeader.deserializeBinary(header.getChannelHeader_asU8());
  if (provenance.getChannelId() !== CHANNEL || provenance.getTxId() !== txId) {
    throw new Error("Unexpected Fabric transaction provenance");
  }
  return processed.getValidationcode();
}
