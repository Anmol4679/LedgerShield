# LedgerShield REST API

All routes below use the local Express server at `http://127.0.0.1:3001/api`. Writes use JSON and require an `Idempotency-Key` of 16–100 letters, digits, periods, underscores or hyphens. Send the configured local demo credential as a Bearer token. Keep `.env.phase3` private and use the provided demo command to exercise HTTP without printing tokens.

Each token identifies one bank and one role. The server chooses the corresponding enrolled Fabric signer. The API trusts its locally generated credentials and the Fabric CAs, peer TLS and chaincode authorization. HTTP is bound to loopback for the academic demo. Production operation would require transport security, managed credentials, rotation, and a production identity and authorization design. Requests are limited to 16 KiB and use process-local rate limits.

## Read routes

| Method and path | Scope and parameters |
| --- | --- |
| GET `/accounts` | Accounts owned by the caller's bank. Optional `q` matches a fragment of the account ID. |
| GET `/accounts/:id` | One account owned by the caller's bank, including `availableBalancePaise`. |
| GET `/payments` | Payments involving the caller's bank. Optional `q` matches payment, sender or receiver ID. Filter by `status`, `direction=incoming\|outgoing`, `from` and `to` in ISO UTC. |
| GET `/payments/:id` | The latest projected record for a visible payment. |
| GET `/payments/:id/history` | Committed events in block, transaction and event order, including resulting state and any assessment or decision that triggered the transition. |
| GET `/payments/:id/assessments` | Immutable assessment records and their commit positions for a visible payment. |
| GET `/payments/:id/reviews` | Immutable review records and their commit positions for a visible payment. |
| GET `/alerts` | Internal simulated alerts for visible payments, optionally filtered by `HOLD`, `SETTLED` or `REJECTED`. Includes the original hold block, risk scores and resolution transaction. |
| GET `/ledger/status` | PostgreSQL connectivity, Gateway connectivity, ledger height, checkpoint, last processed block and current lag. |
| GET `/dashboard/summary` | Counts and total paise grouped by payment status for the caller's bank. |

Account and payment lists, history, and alerts accept `limit` (1–100, default 25) and `offset` (default 0) and return `items` with `page.nextOffset`. Time filters include `from` and exclude `to`. Large integers such as paise, block numbers, and aggregate counts are serialized as decimal strings. The public loopback `GET /health` continues to report backend PostgreSQL readiness.

## Write routes

| Method and path | Role | Required fields |
| --- | --- | --- |
| POST `/accounts` | `account-admin` | `accountId`, `openingBalancePaise` |
| POST `/payments` | `payment-operator` | `paymentId`, `senderAccountId`, `receiverAccountId`, `amountPaise`. Optional `assessmentMode` enrolls an explicit fixture. |
| POST `/payments/:id/assessments` | `risk-assessor` of a participating bank, for enrolled bootstrap fixtures | `paymentCreationTransactionId`, integer `score` (0–10,000), `modelVersion`, lowercase SHA-256 hex `modelDigest` and `reportHash` |
| POST `/payments/:id/reviews` | `reviewer` of a participating bank | `decision` and `reasonCode` |

Use synthetic `syn-` identifiers and canonical decimal strings for paise. Decision and reason codes are listed in the [contract protocol](architecture.md#risk-and-review-protocol).

`assessmentMode: "ml"` requires a `syn-ml-` payment ID and `LS_ML_AUTOMATION=1` on the API. `assessmentMode: "bootstrap"` requires a `syn-bootstrap-` payment ID and allows explicit synthetic scores for history construction. Omitting the mode creates a reservation without an assessment enrollment. The API refuses manual scores for automatic payments. Previously pending reservations have no enrollment.

| HTTP result | Meaning |
| --- | --- |
| 201 with `outcome=VALID` | Fabric validated the commit. The response identifies the transaction and indicates `INDEXED` or `AWAITING_INDEXING`. Read the payment projection for its eventual state. |
| 202 with `outcome=UNKNOWN` | Commit is unconfirmed. Repeat the identical request with the same idempotency key to reconcile the saved transaction ID against Fabric. |
| 409 with `outcome=INVALID` | Fabric invalidated the transaction. A concurrency conflict reports `MVCC_READ_CONFLICT`. Re-read the payment and decisions before making a deliberate new request. |
| 409 with `IDEMPOTENCY_KEY_REUSED` | The key was previously bound to different invocation arguments. |
| 422 with `outcome=REJECTED` | Fabric rejected the proposal before submission. The response contains a structured contract code. |
| 400, 401, 403, 404, 413, 429 or 503 | Invalid input, credentials, authorization or resource scope, size or rate limit, or a dependency failure. An interrupted write should be reconciled using its original key. |

If an interrupted request stopped before submission, the result can remain unknown indefinitely. The server does not issue a second proposal for the same key. Verify the original transaction and current Fabric state before deciding whether a new attempt is safe.

## Off-chain reports

The report format is `ledgershield-report-v1`. Hash the UTF-8 bytes of compact JSON with no trailing newline. Encode this positional array:

~~~text
[
  format,
  [paymentId, creationTransactionId, createdAt, senderAccountId, receiverAccountId,
   senderMSP, receiverMSP, amountPaise, currency],
  assessorMSP, score, modelVersion, modelDigest, featureSchemaVersion,
  [cutoffBlockNumber, cutoffTransactionPosition],
  [explanationMethod, [[featureName, contributionMicros], ...]]
]
~~~

Feature entries have distinct ASCII names and sort in ascending ASCII order. Contribution values are bounded signed integers in millionths. The block number is a decimal string, the position and score are integers, and the payment timestamp retains nine fractional digits in UTC. Hashes use lowercase hexadecimal. Shared vectors under `tests/fixtures/` cover both implementations.

Use `npm run report:store -- /path/to/report.json` to verify a supplied report against the corresponding Fabric assessment and save it in the separate off-chain schema. The command verifies both report and immutable payment binding. An evidence digest verifies the integrity of a matching report. Model accuracy and honest inference require separate validation. Historical assessments without matching report content remain metadata-only.

## Live ML reports and dashboard reads

- `GET /payments/:id/risk-reports` returns each bank's job state, observed indicators, timing, canonical report, hash and live verification against the corresponding Fabric assessment. The caller must be a participant. `PENDING` awaits work, `PREPARED` preserves the report, `SUBMITTED` awaits confirmation, and `VERIFIED` records a matched attestation. `FAILED` and `CONFLICT` expose bounded retry exhaustion or integrity and identity problems.
- `GET /payments/:id/graph` returns reservation-time settled edges involving a candidate endpoint and the caller's bank. The report's input digest instead covers the complete authorized consortium context used by the worker.
- `GET /alerts` includes endpoint IDs and the last recorded ML report verification state, model version, observed indicators and relevant transaction IDs alongside scores and payment status. Use the report endpoint for a fresh integrity check.
- `GET /ml/status` is reviewer-only and returns aggregate job counts, the latest worker heartbeat and eligible reservations waiting for an indexer.

The worker first verifies the FastAPI report using the v1 serializer. It then sets the explanation method to `ctx-observed-v1-` plus the unpadded base64url SHA-256 of the UTF-8 JSON array `[contextDigest, observedIndicators]`. The input digest is SHA-256 over the exact UTF-8 JSON request bytes. The canonical report keeps its existing v1 shape, with the observation commitment in the method and an empty per-feature contribution array. The returned indicators describe context and are separate from individual feature attribution.

## Phase 5 browser reads and fixture preparation

The dashboard keeps its bearer token in memory and retrieves the authenticated principal from `GET /session`. The same credentials and participant rules apply to browser requests and direct HTTP calls.

| Method and path | Scope and parameters |
| --- | --- |
| GET `/session` | Returns the authenticated principal’s bank and role. |
| GET `/dashboard/activity` | Authorized reservations by current state, activity date, sender organization, scores and evidence source. Accepts `from` and `to` UTC filters. |
| GET `/ledger/events` | Indexed valid transactions for owned accounts and visible payments. Search by `q` and page by `offset`. |
| GET `/graph/settled` | The latest 250 settled edges within bank scope. Accepts `from`, `to`, and exact endpoint `account`. Returns a truncation flag. |
| GET `/system/dependencies` | Independent peer heights, committed lifecycle definition when available, ML availability and model pin. Worker details require a reviewer. |
| GET `/research/metrics` | Validated Phase 4A metrics from the configured local experiment run. |
| GET `/research/charts/:name` | An allowlisted generated chart, served as an isolated image. |
| GET `/demo/status` | Reports whether fixture preparation is enabled for the current principal and whether a cooldown applies. |
| GET `/demo/health` | Authenticated. Reports Express reachability, PostgreSQL, Fabric Gateway, a fresh and caught-up indexer, FastAPI model availability and a fresh worker heartbeat. |
| POST `/demo/scenarios` | Explicitly enabled Bank A operator only. Accepts `scenario` of `normal`, `review` or `rejection`. The guided client supplies a UUID `Idempotency-Key`. Returns the validated reservation or HTTP 202 while the original request is pending. |
| GET `/demo/runs/:key` | Bank A operator or an indexed fixture’s participating reviewer. Returns the preparation state, validated reservation reference if observed, and projected payment and fixture balances. The key is a UUID. |
| GET `/demo/scenarios/:id/balances` | Bank A operator only. Returns both projected balances for the original synthetic fixture pair. |

Payment lists also accept `sender` MSP and `sort=newest\|oldest\|amount`. Alert lists accept search, `status=resolved`, `minScore=6000\|8000`, and ordering. Newly created reports include an observed feature vector. The `ctx-observed-v2-` commitment extends the v1 JSON array with lexically sorted feature-name and value pairs. The canonical report retains its v1 shape. Earlier report hashes verify through their original commitment and have no stored feature vector.

Demo preparation calls the existing authorized APIs for synthetic bootstrap and reservation. It accepts only a scenario enum, runs one fixture at a time, and applies a cooldown after every attempt. The off-chain preparation record binds the request key to one scenario and the exact synthetic accounts and candidate payment. Replaying the same key checks the original preparation. A different scenario with the same key returns HTTP 409. General account and payment reads retain their existing scope. Fixture balance access extends only to the two synthetic accounts for that run. These endpoints use indexed evidence and may lag a valid Fabric commit. A failed preparation may leave partial bootstrap records. Check the run with its original key and search by the run identifier before starting a replacement.

## Phase 6 research artifacts

Authenticated reads `GET /research/phase6/ml` and `GET /research/phase6/ledger` expose schema-validated aggregates from the published local research run. These reads do not access raw benchmark transactions, credentials, or model bytes. `GET /research/phase6/charts/:name` serves allowlisted SVG images with an isolated content security policy. This is a recorded test snapshot. Continue to use the system dependency and ledger status routes for live health.
