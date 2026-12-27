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

## Payment contract

The `ledgershield` chaincode on the `ledgershield` channel requires peer endorsements from both `Org1MSP` and `Org2MSP`. Each existing CA issues synthetic client certificates with a `ledgershield.role` attribute. The contract reads the MSP ID and role from Fabric `ClientIdentity`. Normal Gateway calls use the corresponding enrolled client certificate. Fabric administrator identities are used for channel and lifecycle operations. [Fabric test network](https://hyperledger-fabric.readthedocs.io/en/release-2.5/test_network.html) · [Fabric CA attribute access control](https://hyperledger-fabric-ca.readthedocs.io/en/latest/users-guide.html)

| Role | Phase 2B access |
| --- | --- |
| `account-admin` | Create accounts owned by the caller's bank and read consortium records |
| `payment-operator` | Reserve from accounts owned by the caller's bank and read consortium records |
| `risk-assessor` | Submit one assessment per participating bank and payment, and read consortium records |
| `reviewer` | Submit one decision per participating bank and held payment, and read consortium records |

| Record | Composite key | Stored fields |
| --- | --- | --- |
| Account | `account`, `accountId` | `accountId`, `ownerMSP`, `bankId`, `currency`, `balancePaise`, `reservedPaise`, `createdAt`, `creationTransactionId`, `schemaVersion` |
| Payment | `payment`, `paymentId` | Payment ID, account IDs and MSPs, amount, currency, state, creation transaction and timestamp, schema and policy versions, and settlement or rejection metadata |
| Assessment | `riskAssessment`, `paymentId`, assessor MSP | Payment ID, creation transaction ID and payment digest, integer score, model version and digest, report hash, assessor MSP, policy version, transaction ID and timestamp |
| Review | `reviewDecision`, `paymentId`, reviewer MSP | Payment ID and creation transaction ID, reviewer MSP, pseudonymous actor ID, decision, reason code, transaction ID and timestamp |

Account records use schema version `1`. New payments use version `2` and bind to `mvp-risk-v1`. An ID is a 5–64 character synthetic alias beginning with `syn-`, followed by lowercase ASCII letters, digits and hyphens, with an alphanumeric final character. INR monetary inputs are unsigned canonical decimal strings from `0` to `1000000000000000` paise. Payment amounts must be positive. Arithmetic uses `BigInt` and converts back to strings before serialization. Account responses compute `availableBalancePaise = balancePaise - reservedPaise` and enforce a nonnegative reservation no greater than the balance.

- `CreateAccount` issues the starting balance once per unique ID, derives the bank from the caller's MSP and emits `SyntheticAccountOpened` with the opening amount and transaction metadata.
- `GetAccount`, `ListAccounts`, `GetPayment`, `ListPayments`, `GetRiskAssessments` and `GetReviewDecisions` allow authorized roles from either consortium organization. Account and payment lists read their respective composite-key range and close the Fabric iterator. Assessment and review queries read the two bank-specific keys.
- `InitiatePayment` reads the payment key and both accounts, checks sender ownership and available funds, then writes the updated sender reservation and an `AWAITING_ASSESSMENTS` payment in the same Fabric transaction. The sender's balance and the receiver account remain as they were. A valid commit emits `PaymentReserved`. Fabric MVCC validates the keys read by each proposal so two concurrent reservations from the same balance cannot both commit. [Fabric read-write set semantics](https://hyperledger-fabric.readthedocs.io/en/release-2.5/readwrite.html)

The record timestamp comes from the signed Fabric proposal and retains nanoseconds. Use ledger block and transaction order for authoritative sequencing. Gateway callers check transaction validation status before reporting a successful write. [Fabric Gateway](https://hyperledger-fabric.readthedocs.io/en/release-2.5/gateway.html)

## Risk and review protocol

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

1. `InitiatePayment` requires a sender and receiver at distinct banks. It creates the payment and reserves funds atomically. `PROPOSED` is a logical step in this operation.
2. `SubmitRiskAssessment(paymentId, paymentCreationTransactionId, score, modelVersion, modelDigest, reportHash)` accepts one immutable assessment per participating bank while the payment is awaiting assessments. The score is stored as an integer from 0 through 10,000. Both digests are lowercase SHA-256 hex. Chaincode checks the creation transaction ID and records a SHA-256 digest of the immutable payment terms. The digest hashes a UTF-8 JSON array containing domain `ledgershield.payment.v1`, payment ID, creation transaction ID, creation timestamp, sender and receiver account IDs, sender and receiver MSP IDs, amount in paise and currency, in that order. The policy version comes from the ledger payment.
3. The illustrative `mvp-risk-v1` policy uses a threshold of **6,000 out of 10,000**. One assessment leaves funds reserved and the payment pending. With both assessments, either score at or above 6,000 causes `HOLD`. Two lower scores cause `SETTLED`, with an atomic sender balance debit, sender reservation debit and receiver balance credit.
4. `SubmitReviewDecision(paymentId, decision, reasonCode)` accepts one immutable decision per participating bank while held. `APPROVE` permits `VERIFIED_PAYMENT` or `FALSE_POSITIVE`. `REJECT` permits `SUSPECTED_FRAUD` or `POLICY_VIOLATION`. The first approval keeps the reservation in place. A second approval from the other bank settles. A rejection releases only that payment's reservation and preserves both settled balances. `SETTLED` and `REJECTED` are terminal. The reviewer actor ID hashes a domain, the authenticated MSP and Fabric client identity ID so the ledger need not retain the raw identity.
5. Competing requests read the payment and both organization-specific keys. Final balance changes also read their affected account keys. Fabric validation rejects stale proposals. A client that sees an MVCC conflict should re-read the payment and its assessment or review records, then submit a new proposal only if the action remains valid.

Version `1.1.0` reuses the Phase 2A state and composite keys without a migration transaction. A legacy version-`1` cross-bank payment with no policy version uses `mvp-risk-v1` and adopts schema version `2` when its first valid assessment commits. Legacy intra-bank records remain readable and pending because two distinct participants are required for actions in this prototype.

### Committed events

| Event | Trigger |
| --- | --- |
| `PaymentReserved` | Initial reservation, using the Phase 2A payment event format |
| `RiskAssessmentRecorded` | First assessment |
| `PaymentHeld` | Second assessment crosses the threshold for either bank |
| `ReviewRecorded` | First approval |
| `PaymentSettled` | Second low-risk assessment or second approval |
| `PaymentRejected` | Valid reviewer rejection |

A transaction emits one event. When an assessment or review causes a transition, its event includes the triggering record, resulting payment, and transaction metadata. A consumer must use committed chaincode events or filter raw block transactions by validation code before projecting them. Deduplicate with channel and transaction ID and use block order for event ordering.

### Trust and failure assumptions

Fabric endorsers confirm that the transaction simulation follows the deployed contract. A bank's certificate-backed evidence and approval are separate application decisions. The prototype trusts the consortium's CA enrollment, role issuance, endorser integrity and protection of signing keys. Matching a report hash verifies integrity against that report. Evaluating a model's conclusions requires separate validation. Full reports and model artifacts stay off-chain.

An absent assessment or review can leave a reservation pending indefinitely. The payment remains in its prior state if a credit would exceed the receiver cap. There is no timeout, unilateral override or recovery transaction in this phase. The scores used by the tests and demo are synthetic, and the threshold is illustrative.

## Cross-bank tracing and audit

Build a directed graph of synthetic accounts and committed payment flows, keyed by stable ledger identifiers. Use transaction time and a defined snapshot boundary when computing graph features. Evaluate candidate payments against prior committed context to limit temporal leakage. Store features and explanations off-chain with references to the payment, ledger snapshot and assessment version.

Consume valid committed events using durable checkpoints and idempotent writes. Use the channel, block height, transaction ID and event identity to correlate PostgreSQL records with ledger entries. Generate reviewer and regulator alerts from committed holds. Review actions return through Fabric before the derived views update.

Use the `PaymentReserved` creation transaction ID and the immutable terms to correlate off-chain graph reports with their on-chain assessments.
