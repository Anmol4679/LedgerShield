# Phase 6 threat model and security evidence

## Assets and assumptions

Ledger assets are settled and reserved balances, payment states, the legal order of transactions in the channel, and the bindings between payment, assessor, review decision and report digest. Other protected assets are MSP signing material, bank API credentials, temporal feature inputs, source model bytes, canonical reports, and the projection checkpoint.

| Boundary | Trust and protections | Residual exposure |
| --- | --- | --- |
| Browser → Express | Bank credentials are local and held in browser memory. Express resolves the actor, role and eligible signer. Inputs are bounded, writes are idempotent and errors preserve commit uncertainty. | A stolen valid token grants its role. Local demo authentication lacks production session controls, hardware-backed keys and institutional separation. |
| Express or worker → Fabric | TLS and CA-issued MSP roles authenticate the actors. Chaincode checks sender ownership, participant bank, role, thresholds and legal state transitions. Two endorsing peers validate the combined workflow. | Both organizations and the orderer share a host. Physical isolation, key recovery, coordinated bank compromise and Byzantine ordering tolerance are outside this evaluation. |
| Fabric → projection | Ordered blocks, validation filtering and atomic checkpoint updates govern the read model. Reconciliation compares a caught-up projection to Fabric. | An operator with SQL privileges can alter the projection. Reconciliation detects measured changes by comparing with ledger state. The checkpoint alone does not authenticate each SQL row. |
| Projection → ML → worker | The worker uses the exclusive reservation cutoff, authenticated loopback inference and the pinned artifact. Audit evidence binds model digest, context digest and report bytes. | The model consumes a trusted projection, so incomplete or manipulated inputs can affect decisions. A digest verifies content integrity. It does not verify model correctness, fair treatment or the scorer's execution. |
| Worker and reviewer continuity | Bounded retries, durable proposals and authoritative reconciliation preserve uncertainty. Missing assessments or review decisions leave funds reserved. | Shared host or service loss can delay both assessments. A reservation lacks an automatic expiry. Manual decisions still depend on reviewer availability. |

The evaluated adversaries are a holder of a valid credential with an insufficient role, a client attempting a wrong-bank operation, concurrent honest submitters with stale reads, and a local process or database principal corrupting off-chain state. The fault model also includes a lost commit response and a temporarily unavailable ML service. Keep the benchmark on the academic network. Existing fault-injection suites use synthetic identities and isolated local fixtures.

## Evidence matrix

Previous means a completed Phase 5 regression of the corresponding suite. Phase 6 means measured or checked again by the new harness. Commands to reproduce the prior tests appear in the [evaluation report](README.md#reproduce).

| Test | Observed protection | Evidence and provenance |
| --- | --- | --- |
| Unauthorized payment initiation | Account administrator denied by the API. An operator at Bank A cannot reserve a Bank B balance. | Previous browser role and Fabric reservation tests. |
| Unauthorized assessment submission | Reviewer and non-application member cannot attest. The API rejects manual score overrides for an ML enrollment. | Previous Fabric payment lifecycle and Phase 4B outage fixture. |
| Bank identity impersonation | Role and organization headers do not grant privileges. An injected owner field fails input validation. | Previous Phase 3 authentication suite. |
| Duplicate review decisions | The chaincode prevents the same bank from replacing an immutable decision. Concurrent review transactions demonstrate validation conflict and a state-aware retry. | Previous Fabric payment lifecycle suite. |
| Single-bank approval | One bank approval leaves the payment held and the reserved balance unchanged. Separate approvals settle. | Previous browser and Fabric payment lifecycle suites. |
| Concurrent spending | All contenders endorse against one sender version. Fabric validates only one reservation per wave. Winners settle and the resulting balances reconcile with valid payments. | Phase 6 shared-sender trials, plus the previous two-client regression. |
| Invalid transaction exclusion | Validation codes identify invalid attempts, and their IDs remain absent from the indexed transaction table once the checkpoint passes the block. | Phase 6 contention harness, plus previous Phase 3 backfill and Fabric endorsement tests. |
| Tampered off-chain reports | The SHA-256 verification succeeds on the canonical report and fails on a modified copy. | Previous Phase 4B CLI and browser proof tests. Phase 6 times successful authenticated verification of genuine reports. |
| PostgreSQL projection tampering | A deliberately modified row in an isolated projection is detected. Fabric state stays intact and replay reconstructs the authoritative state. | Previous Phase 3 test with a shadow schema. |
| Indexer interruption and recovery | An incomplete block rolls back. A disconnected worker resumes from the committed checkpoint without duplicated records. | Previous Phase 3 rollback and reconnection test. |
| ML service failure | Temporarily unavailable inference leaves the reservation in place. Recovery verifies both reports without a fabricated score. | Previous Phase 4B controlled local HTTP failure test. |
| Unknown transaction submission | A lost response triggers reconciliation by the original transaction ID and exact idempotency key. An already committed assessment completes without a second reservation or replacement attestation. | Previous Phase 3 HTTP and Phase 4B worker-restart tests. |

The previous Phase 5 evidence includes 29 Fabric checks, 14 Phase 3 checks, seven Phase 4B checks and four browser tests. Offline logs may remain under the local ignored `.phase5/` directory. Executable assertions are versioned under [tests](../../../tests). These checks demonstrate policy behavior in the recorded scenarios. They leave collusion, credential compromise, denial of service, privacy at institutional scale, classifier bias, and adversarial ML outside the measured fault model.
