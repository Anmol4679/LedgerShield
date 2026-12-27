# Architecture

LedgerShield will test whether two independent, graph-derived risk attestations can drive pre-settlement holds and joint bank review on a shared permissioned ledger. The contribution remains a hypothesis until evaluation.

## Components and authority

| Component | Responsibility |
| --- | --- |
| Hyperledger Fabric | Shared ledger for balances, reservations, payment states, risk attestations and review decisions. Committed transactions provide tamper-evident history. [Fabric ledger](https://hyperledger-fabric.readthedocs.io/en/release-2.5/ledger/ledger.html) |
| TypeScript chaincode | Enforce organization permissions, deterministic payment transitions and atomic balance updates. |
| Express and Fabric Gateway | Expose role-scoped APIs, submit transactions with the appropriate Fabric client identity and check commit status before reporting outcomes. [Fabric Gateway](https://hyperledger-fabric.readthedocs.io/en/release-2.5/gateway.html) |
| FastAPI risk service | Compute NetworkX graph features and score candidate payments with Logistic Regression and Random Forest. Simulate separate Bank A and Bank B assessment contexts with versioned model, graph and feature inputs. |
| PostgreSQL | Store off-chain risk reports, graph projections, alert delivery state and dashboard indexes. Rebuild ledger-derived views from valid committed events. |
| React | Provide bank reviewer and simulated regulator views in later phases. Cytoscape.js is planned for interactive money-flow tracing. |

`Org1MSP` represents Bank A and `Org2MSP` represents Bank B. A Gateway signer must match the requesting service or reviewer identity. Endorsement and reviewer approval are separate controls. The simulated regulator will receive authorized read-only views through the API.

## Phase 2A contract

The `ledgershield` chaincode on the `ledgershield` channel requires peer endorsements from both `Org1MSP` and `Org2MSP`. Each existing CA issues synthetic client certificates with a `ledgershield.role` attribute. The contract reads the MSP ID and role from Fabric `ClientIdentity`. Normal Gateway calls use the corresponding enrolled client certificate. Fabric administrator identities are used for channel and lifecycle operations. [Fabric test network](https://hyperledger-fabric.readthedocs.io/en/release-2.5/test_network.html) · [Fabric CA attribute access control](https://hyperledger-fabric-ca.readthedocs.io/en/latest/users-guide.html)

| Role | Phase 2A access |
| --- | --- |
| `account-admin` | Create accounts owned by the caller's bank and read consortium records |
| `payment-operator` | Reserve from accounts owned by the caller's bank and read consortium records |
| `risk-assessor` | Read consortium records |
| `reviewer` | Read consortium records |

| Record | Composite key | Stored fields |
| --- | --- | --- |
| Account | `account`, `accountId` | `accountId`, `ownerMSP`, `bankId`, `currency`, `balancePaise`, `reservedPaise`, `createdAt`, `creationTransactionId`, `schemaVersion` |
| Payment | `payment`, `paymentId` | `paymentId`, `senderAccountId`, `receiverAccountId`, `senderMSP`, `receiverMSP`, `amountPaise`, `currency`, `status`, `createdAt`, `creationTransactionId`, `schemaVersion` |

Both schemas start at version `1` and use INR. An ID is a 5–64 character synthetic alias beginning with `syn-`, followed by lowercase ASCII letters, digits and hyphens, with an alphanumeric final character. Monetary inputs are unsigned canonical decimal strings from `0` to `1000000000000000` paise. Payment amounts must be positive. Arithmetic uses `BigInt` and converts back to strings before serialization. Account responses compute `availableBalancePaise = balancePaise - reservedPaise` and enforce a nonnegative reservation no greater than the balance.

- `CreateAccount` issues the starting balance once per unique ID, derives the bank from the caller's MSP and emits `SyntheticAccountOpened` with the opening amount and transaction metadata.
- `GetAccount`, `ListAccounts`, `GetPayment` and `ListPayments` allow the four authorized roles from either consortium organization. List operations read their respective composite-key range and close the Fabric iterator.
- `InitiatePayment` reads the payment key and both accounts, checks sender ownership and available funds, then writes the updated sender reservation and an `AWAITING_ASSESSMENTS` payment in the same Fabric transaction. The sender's balance and the receiver account remain as they were. A valid commit emits `PaymentReserved`. Fabric MVCC validates the keys read by each proposal so two concurrent reservations from the same balance cannot both commit. [Fabric read-write set semantics](https://hyperledger-fabric.readthedocs.io/en/release-2.5/readwrite.html)

The record timestamp comes from the signed Fabric proposal and retains nanoseconds. Use ledger block and transaction order for authoritative sequencing. Gateway callers check transaction validation status before reporting a successful write. [Fabric Gateway](https://hyperledger-fabric.readthedocs.io/en/release-2.5/gateway.html)

## Planned payment protocol after Phase 2A

```mermaid
stateDiagram-v2
    [*] --> PROPOSED
    PROPOSED --> AWAITING_ASSESSMENTS: Reserve funds
    AWAITING_ASSESSMENTS --> SETTLED: Both bank assessments below threshold
    AWAITING_ASSESSMENTS --> HOLD: Both assessments recorded and either is high risk
    HOLD --> HOLD: First bank approval recorded
    HOLD --> SETTLED: Second bank approval and settlement
    HOLD --> REJECTED: Either reviewer rejects and funds are released
```

1. Validate account ownership, positive amount, destination and available funds. Use exact integer minor units and a stable payment ID. Create the proposal and reserve funds in the same transaction as entry into `AWAITING_ASSESSMENTS`. `PROPOSED` is a logical step in this operation.
2. Accept at most one attestation per payment and bank from its authorized assessor. Record the bounded integer risk score, model and feature versions, policy version and graph snapshot reference. Bind the threshold to the payment's policy version. A missing assessment leaves funds reserved and the payment pending.
3. Once both attestations are recorded, settle atomically if both scores are below their applicable thresholds. Put the payment on `HOLD` if either score meets or exceeds its threshold. The reservation persists while reviewers decide.
4. While held, accept one approval per bank. The second bank's approval settles the reserved debit and destination credit atomically. If either reviewer rejects before settlement, release the reservation and record `REJECTED`. Terminal states are final.
5. Use state reads and writes on the same payment and affected balances to enforce concurrency invariants. On retry, query the committed state by payment ID and organization before resubmitting. Phase 2A rejects duplicate payment IDs.

## Cross-bank tracing and audit

Build a directed graph of synthetic accounts and committed payment flows, keyed by stable ledger identifiers. Use transaction time and a defined snapshot boundary when computing graph features. Evaluate candidate payments against prior committed context to limit temporal leakage. Store features and explanations off-chain with references to the payment, ledger snapshot and assessment version.

Consume valid committed events using durable checkpoints and idempotent writes. Use the channel, block height, transaction ID and event identity to correlate PostgreSQL records with ledger entries. Generate reviewer and regulator alerts from committed holds. Review actions return through Fabric before the derived views update.

Phase 2B will use `creationTransactionId` and the valid `PaymentReserved` event to connect independent bank attestations to each pending payment. Bind each attestation to the invoking assessor's certificate and its organization.
