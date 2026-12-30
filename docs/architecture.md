# Architecture

LedgerShield will test whether two independent, graph-derived risk attestations can drive pre-settlement holds and joint bank review on a shared permissioned ledger. The contribution remains a hypothesis until evaluation.

## Components and authority

| Component | Responsibility |
| --- | --- |
| Hyperledger Fabric | Shared ledger for balances, reservations, payment states, risk attestations and review decisions. Committed transactions provide tamper-evident history. [Fabric ledger](https://hyperledger-fabric.readthedocs.io/en/release-2.5/ledger/ledger.html) |
| TypeScript chaincode | Enforce organization permissions, deterministic payment transitions and atomic balance updates. |
| Express and Fabric Gateway | Expose principal-scoped APIs, submit transactions with the appropriate Fabric client identity and check commit status before reporting outcomes. [Fabric Gateway](https://hyperledger-fabric.readthedocs.io/en/release-2.5/gateway.html) |
| FastAPI risk service | Compute NetworkX graph features and score candidate payments with Logistic Regression and Random Forest. Simulate separate Bank A and Bank B assessment contexts with versioned model, graph and feature inputs. |
| PostgreSQL | Store off-chain risk reports, graph projections, alert delivery state and dashboard indexes. Rebuild ledger-derived views from valid committed events. |
| React | Render scoped banking, audit and research views. Cytoscape.js visualizes authorized settled transfers. |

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

~~~mermaid
flowchart LR
    Fabric["Fabric ledger"] -->|Validated public write sets and events| Indexer["TypeScript indexer"]
    Indexer -->|Atomic block and checkpoint transaction| PG["PostgreSQL projection"]
    PG -->|Principal-scoped reads| API["Express REST API"]
    API -->|Authenticated proposals and commit status| Fabric
    PG -->|Validated reservations and cutoff history| Worker["Phase 4B assessment worker"]
    Worker -->|Bank-authenticated context| ML["Loopback graph inference"]
    Worker -->|Canonical report before submission| PG
    Worker -->|Two individually authenticated attestations| Fabric
    API --> React["LedgerShield React dashboard"]
~~~

The indexer reads full public blocks with a channel member that has no application write role. It checks each transaction's validation code, follows block-header links, and decodes public LedgerShield key-value writes. This reconstructs every affected account or assessment at its original ledger position, including when the decisive event carries a narrower payload. Raw envelopes, certificates and transient data are kept out of PostgreSQL.

At-least-once delivery uses idempotent, transactionally committed projection updates. Each SQL transaction locks the channel checkpoint, confirms the current tip, writes the block and advances the explicit next-block position. The restarted stream begins at the last completed block to verify its hash. A duplicate hash is a no-op. Gaps and inconsistent tips halt processing. Connection failures retry with bounded delay.

Bank reads are scoped to owned accounts and payments in which their organization participates. Write requests bind their idempotency key to the authenticated principal and exact invocation. The API records the proposal transaction ID before submission. A client with an ambiguous outcome repeats the same request with the same key, which triggers a Fabric status lookup. Database projection can lag valid commits. Internal fraud alerts index committed holds and retain the original scores and hold transaction when resolved.

The graph interface treats each settled payment as one directed edge between pseudonymous accounts. It filters by settlement time and by a strict cutoff in ledger order `(block, transaction position)`. The caller uses the candidate payment’s reservation as the cutoff to exclude subsequent information. PostgreSQL retains the exact paise string and signed timestamp in the record.

Assessment reports and API submission records use a separate off-chain schema. A replacement projection can replay from zero into a new schema without deleting the original schemas, reports or Fabric data. Reconciliation compares account, payment, assessment and review records at a stable Fabric tip. It requires a caught-up projection and a quiet enough ledger to obtain a consistent comparison.

## Phase 4A offline scoring

The Python service accepts a candidate reservation and authenticated, caller-supplied history in the settled-edge query format. Its NetworkX multigraph preserves each settled payment as a parallel edge where applicable. A candidate's reservation position is the exclusive cutoff. The scorer also excludes the candidate's own ID and excludes forward-dated settlements from lookback windows. Signed timestamps define window membership and ledger positions determine which records had committed.

FastAPI binds inference requests to a local bank credential and checks candidate participation. The service loads an operator-selected local model only after verifying its independently configured digest and feature schema. Inference returns its score, metadata, feature values, observed indicators, and the hash of a Phase 3-compatible assessment report. [Experiment, API and trust assumptions](phase4a-research.md)

## Phase 4B live assessments

The payment API records synthetic opt-in alongside the reserved Fabric transaction ID in the idempotency transaction. The worker schedules one job per participating MSP only for a matching projected reservation beyond which the indexer checkpoint has advanced. It then obtains the valid reservation from the Fabric block, checks the immutable payment terms, and reads the complete 24-hour graph input in a read-only Repeatable Read snapshot. Pages use strict settlement-position order and the reservation cutoff. The signed timestamps filter the exact window after a slightly wider SQL scan handles timestamp rounding. Final-position, forward-dated, canceled and self edges are excluded. A context over the model's 5,000-edge limit fails visibly. [PostgreSQL snapshot semantics](https://www.postgresql.org/docs/16/transaction-iso.html)

Each bank uses its own existing CA-backed assessor and loopback inference credential. Both bank jobs use the shared locally pinned forest and authorized consortium history. Separate authenticated approvals and assessments establish signer identity. Statistical model independence and separate physical infrastructure would require a different deployment. The pinned model was evaluated on synthetic panels and misses a substantial fraction of suspicious labels at the illustrative 6,000 threshold. Reviewers receive observed indicators and simulated alerts.

Workers serialize local job attempts using a PostgreSQL advisory lock. Unique rows prevent duplicate scheduling. The worker verifies the inference report, adds a commitment to the exact input digest and ordered observations, and archives its canonical UTF-8 text before creating an attestation proposal. A transaction ID is recorded durably before submission. Unknown outcomes are resolved using the recorded ID and authoritative assessment reads. An exact on-chain match completes the job, and a conflicting assessment pauses it for inspection. After a confirmed MVCC conflict or a failed endorsement, a new proposal can reuse the immutable prepared report. Recoverable failures back off with a retry limit. Fabric remains authoritative for the payment and balances. [Fabric commit and validation](https://hyperledger-fabric.readthedocs.io/en/release-2.5/gateway.html) · [PostgreSQL advisory locks](https://www.postgresql.org/docs/16/explicit-locking.html)

The checkpoint and the matching reservation hash establish the indexed prefix boundary. Projection rows remain a trusted derived read model and can be checked using reconciliation or an independent replay. The report hash establishes integrity for the canonical report and its context and observation digests. Model accuracy and faithful execution require separate evidence. The academic demo uses synthetic payments and existing local identities.


## Phase 5 browser boundary

Vite serves the local React application and proxies API traffic to loopback Express. Authentication binds a memory-only browser credential to a server-derived bank and role. Every write still uses the CA-enrolled signer assigned by Express and the unchanged Fabric contract. The dashboard polls relevant views, distinguishes validated commits from indexed state, and reconciles ambiguous writes with their original idempotency key.

The visual graph is bounded and linked to individual settled transfers. Reservation-time investigation reads a participant-visible subset of the worker’s consortium-authorized snapshot. Frontend tamper verification hashes a copy of canonical report bytes and leaves the report store untouched. The health display probes both peer endpoints, the projection, and the FastAPI model endpoint independently. The Browser Demo uses a narrowly scoped operator-only preparation route. Review decisions remain exclusively in the authenticated reviewer workflow.

## Guided demo boundary

Guided Demo is the default workspace. Advanced Dashboard keeps the existing modules and bank-scoped reads. The sign-in response identifies the principal. The browser stores only run references, retry counters, and the current step in its tab session. Every review is validated independently using the reviewer identity for the signed-in bank.

The `browser_demo_runs` table links one request UUID to a synthetic fixture. It preserves the account baseline captured before reservation and the resulting reference. Payment status and current balances are read from the valid-block projection. A participating reviewer can read only the exact synthetic fixture pair using the run reference. Actual settlement, review, and rejection continue through the existing Fabric transaction APIs. A fresh run creates new synthetic identities for the accounts and preserves ledger history.

The guided system check combines PostgreSQL reachability, a Fabric Gateway observation, the indexer's projection checkpoint and heartbeat, the worker's heartbeat, and FastAPI model availability. A fresh worker heartbeat describes liveness. Individual assessment outcomes remain visible through the committed payment and report endpoints.
