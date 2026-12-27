import type { Contract, Network, Status } from "@hyperledger/fabric-gateway";

export interface BankConnection {
  mspID: string;
  network: Network;
  contract: Contract;
  evaluate(name: string, ...args: string[]): Promise<unknown>;
  submit(name: string, ...args: string[]): Promise<{record: unknown; status: Status}>;
  observeCommit(status: Status): Promise<void>;
  close(): void;
}
export const CHANNEL: string;
export const CHAINCODE: string;
export const fabricSamplesDir: string;
export function connectBank(org: number, role: string): Promise<BankConnection>;
export function connectMember(org: number, mspDir: string): Promise<BankConnection>;
