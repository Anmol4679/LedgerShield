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

`Org1MSP` represents Bank A and `Org2MSP` represents Bank B. A Gateway signer must match the requesting service or reviewer identity. Chaincode derives the organization and checks the required role from the authenticated Fabric client identity. Each bank has an assessor role and a reviewer role. Endorsement and reviewer approval are separate controls. The simulated regulator receives authorized read-only views through the API and has no payment signer.

## Proposed payment protocol

```mermaid
stateDiagram-v2
    [*] --> PROPOSED
    PROPOSED --> AWAITING_ASSESSMENTS: Reserve funds
    AWAITING_ASSESSMENTS --> SETTLED: Both bank assessments below threshold
    AWAITING_ASSESSMENTS --> HOLD: Both assessments recorded and either is high risk
    HOLD --> HOLD: First bank approval recorded
    HOLD --> APPROVED_AND_SETTLED: Second bank approval and settlement
    HOLD --> REJECTED: Either reviewer rejects and funds are released
```

1. Validate account ownership, positive amount, destination and available funds. Use exact integer minor units and a stable payment ID. Create the proposal and reserve funds in the same transaction as entry into `AWAITING_ASSESSMENTS`. `PROPOSED` is a logical step in this operation.
2. Accept at most one attestation per payment and bank from its authorized assessor. Record the bounded integer risk score, model and feature versions, policy version and graph snapshot reference. Bind the threshold to the payment's policy version. A missing assessment leaves funds reserved and the payment pending.
3. Once both attestations are recorded, settle atomically if both scores are below their applicable thresholds. Put the payment on `HOLD` if either score meets or exceeds its threshold. The reservation persists while reviewers decide.
4. While held, accept one approval per bank. The second bank's approval settles the reserved debit and destination credit atomically. If either reviewer rejects before settlement, release the reservation and record `REJECTED`. Terminal states are final.
5. Use state reads and writes on the same payment and affected balances to enforce concurrency invariants. On retry, resolve the committed state by payment ID and organization before resubmitting. An identical submission can be recognized as a retry. Conflicting submissions must fail validation.

## Cross-bank tracing and audit

Build a directed graph of synthetic accounts and committed payment flows, keyed by stable ledger identifiers. Use transaction time and a defined snapshot boundary when computing graph features. Evaluate candidate payments against prior committed context to limit temporal leakage. Store features and explanations off-chain with references to the payment, ledger snapshot and assessment version.

Consume valid committed events using durable checkpoints and idempotent writes. Use the channel, block height, transaction ID and event identity to correlate PostgreSQL records with ledger entries. Generate reviewer and regulator alerts from committed holds. Review actions return through Fabric before the derived views update.

Phase 1 runs the service foundations and verifies the existing Fabric deployment through read-only checks. Application payment integration begins in Phase 2.
