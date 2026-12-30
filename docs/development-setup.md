# Development setup

Run commands from the repository root in Ubuntu WSL unless a step specifies Windows PowerShell. The Phase 1 baseline is Node.js 22.12 or newer in the 22.x line, npm 10, CPython 3.14 with `venv`, and Docker Compose with `up --wait`. Docker needs daemon access, and the first installation needs access to npm, PyPI and Docker Hub. [Vite runtime requirements](https://vite.dev/guide/) · [Docker Compose startup options](https://docs.docker.com/reference/cli/docker/compose/up/)

## Install and configure

```bash
npm ci
python3 -m venv ml-service/.venv
ml-service/.venv/bin/python -m pip install --require-hashes --only-binary=:all: -r ml-service/requirements.lock
npm run setup:env
```

`setup:env` creates an ignored root `.env` with a generated local password and mode `0600`. It preserves an existing `.env`. The backend and Compose use the same settings. Leave `POSTGRES_USER` and `POSTGRES_PASSWORD` unset in the shell so the local file supplies their values.

## Check ports and start

Before a cold start, check all four WSL ports.

```bash
npm run check:ports
```

On Windows, check for host-side listeners before the first start if Windows will access the services. Inspect any reported conflicts before launching the affected service. Use `npm run check:ports -- 3001 5173 8000` when the LedgerShield database is already healthy on 5433.

```powershell
Get-NetTCPConnection -State Listen -LocalPort 3001,5173,5433,8000 -ErrorAction SilentlyContinue
```

Start the isolated database and wait for its authenticated SQL health check.

```bash
docker compose --env-file .env -f infrastructure/compose.yaml up -d --no-recreate --wait --wait-timeout 90
docker compose --env-file .env -f infrastructure/compose.yaml ps
```

Run each application command in its own WSL terminal from the repository root.

```bash
npm run dev:backend
```

```bash
ml-service/.venv/bin/python -m uvicorn ledgershield_ml.main:app --app-dir ml-service --host 127.0.0.1 --port 8000
```

```bash
npm run dev:frontend
```

| Service | Address | Expected result |
| --- | --- | --- |
| Backend | `http://127.0.0.1:3001/health` | HTTP 200 after a successful PostgreSQL `SELECT 1`. HTTP 503 if that check fails. |
| ML | `http://127.0.0.1:8000/health` | HTTP 200 with `{"status":"ok"}`. |
| Frontend | `http://127.0.0.1:5173/` | LedgerShield development starter. |
| PostgreSQL | `127.0.0.1:5433` | PostgreSQL 16 serving database `ledgershield`. |

## Verify

```bash
npm run build
npm test
PYTHONPATH=ml-service ml-service/.venv/bin/python -m unittest discover -s tests/ml -v
ml-service/.venv/bin/python -m pip check
curl -fsS http://127.0.0.1:3001/health
curl -fsS http://127.0.0.1:8000/health
curl -fsS http://127.0.0.1:5173/
npm audit
```

The backend health endpoint connects to PostgreSQL from WSL over the published port. If you have a WSL `psql` client, you can also enter the local password at its interactive prompt to run `psql -h 127.0.0.1 -p 5433 -U ledgershield_dev -d ledgershield -W -c 'SELECT current_database(), current_user;'`. Use `pip-audit` from a separate tooling environment to scan the pinned Python dependencies with `pip-audit --require-hashes --disable-pip -r ml-service/requirements.lock`.

With Docker Scout installed, run `docker scout cves local://postgres:16-bookworm` to check the installed PostgreSQL image. Review the image findings before using the database outside local development. [Docker Scout CVE command](https://docs.docker.com/reference/cli/docker/scout/cves/)

When changing Python dependencies, edit `ml-service/requirements.in` and run `uv pip compile --python-version 3.14 --only-binary :all: --generate-hashes requirements.in -o requirements.lock` in `ml-service/`.

## Register PostgreSQL in pgAdmin on Windows

In pgAdmin, right-click **Servers**, select **Register → Server**, and enter the following values. Retrieve the generated password privately from the root `.env` in your local editor. WSL normally forwards Linux services to Windows loopback. [pgAdmin server dialog](https://www.pgadmin.org/docs/pgadmin4/latest/server_dialog.html) · [WSL networking](https://learn.microsoft.com/windows/wsl/networking)

| Field | Value |
| --- | --- |
| Name | LedgerShield (WSL) |
| Host name/address | `127.0.0.1` |
| Port | `5433` |
| Maintenance database | `ledgershield` |
| Username | `POSTGRES_USER` from `.env` |
| Password | `POSTGRES_PASSWORD` from `.env` |

If pgAdmin cannot reach the server, check `docker compose --env-file .env -f infrastructure/compose.yaml ps` in WSL and `Test-NetConnection 127.0.0.1 -Port 5433` in PowerShell. The database publishes port 5432 inside the container to port 5433 on loopback. The existing Windows server uses port 5432. [Docker port publishing](https://docs.docker.com/engine/network/port-publishing/)

The official PostgreSQL image initializes the named Docker volume using the configured local bootstrap role on first start. That role has database superuser privileges within the LedgerShield container. Keep the original credentials for an initialized volume. To rotate the password, change it in PostgreSQL and update the local configuration together. [PostgreSQL official image](https://hub.docker.com/_/postgres)

## Stop

Press **Ctrl+C** in the three application terminals. Stop the LedgerShield PostgreSQL container with the command below. Compose retains the container and the `ledgershield_postgres-data` volume.

```bash
docker compose --env-file .env -f infrastructure/compose.yaml stop
```

## Fabric Phase 2B

Use the running Fabric 2.5 test network with its two peers, orderer, Fabric CAs and existing enrolled CA registrars. Run these commands from the LedgerShield repository root in WSL with Node.js 22, Docker daemon access, `jq`, OpenSSL and `flock`. The default samples directory is `$HOME/projects/fabric-dev/fabric-samples`. Set `FABRIC_SAMPLES_DIR` if your installation is elsewhere.

```bash
npm ci
bash scripts/fabric/network.sh ready
bash scripts/fabric/network.sh channel
bash scripts/fabric/identities.sh
bash scripts/fabric/network.sh upgrade
bash scripts/fabric/network.sh query
```

`ready` queries `basic` on `mychannel` through both peers. Phase 2B expects the existing `ledgershield` channel and Phase 2A definition. `upgrade` first checks the existing version `1.0.0`, sequence `1`, on both peers. It builds and installs the standalone package, obtains both lifecycle approvals, and commits version `1.1.0` at sequence `2`. `query` decodes and verifies the committed `AND('Org1MSP.peer','Org2MSP.peer')` policy on both peers. Re-running the upgrade against the matching version and policy performs verification only. A partial run may reuse matching sequence-2 approvals. An unexpected definition or a conflicting approval halts the script for inspection. [Fabric lifecycle](https://hyperledger-fabric.readthedocs.io/en/release-2.5/chaincode_lifecycle.html)

The enrollment script uses the existing CA registrar MSPs to provision four role certificates per bank. Its default identity directory is the ignored `.fabric/identities` directory, with mode `0700`. For a custom path, set `LEDGERSHIELD_IDENTITY_DIR` beneath `.fabric` or outside the checkout. Keep the directory private and retain it across runs. The script reuses a valid local MSP and preserves partially enrolled artifacts for diagnosis. The Gateway tooling uses TLS and can override the local peer addresses with `LEDGERSHIELD_ORG1_PEER_ENDPOINT` and `LEDGERSHIELD_ORG2_PEER_ENDPOINT`.

### Test and demonstrate

```bash
npm --prefix chaincode ci
npm run test:chaincode
npm run test:fabric
npm run demo:payments
```

`test:chaincode` runs fast validation, authorization and arithmetic tests. `test:fabric` runs the reservation regression and Phase 2B suites using CA-enrolled Gateway clients and real commits. The suites check both peer views, threshold boundaries, immutable decisions, conservation, committed event payloads, invalid transaction filtering and endorsement policy enforcement. Concurrency tests endorse competing proposals against the same state before submitting either. They check validation codes and re-read the live ledger before attempting a retry.

The demo prints the synthetic account IDs, assessment scores, payment states, transaction IDs, commit blocks and balances in paise and INR for each step. It exercises automatic settlement, dual approval and rejection, using unique fixtures on every run. `npm run seed:fabric` remains available for reservation-only fixtures and accepts `-- --accounts-only` for account creation alone. Fixtures remain in ledger history.

### Verify legacy compatibility

Before upgrading another Phase 2A test network, pass the ID of an existing pending synthetic demo payment to `npm run snapshot:legacy -- <payment-id>`. That command verifies the sequence-1 definition, captures the demo and its account balances, and reserves a separate controlled Phase 2A fixture. By default it writes `.fabric/phase2b-baseline.json` with mode `0600` and refuses to replace it. Set `LEDGERSHIELD_LEGACY_BASELINE` for a custom path and use the same setting for both snapshot and tests.

After the upgrade, the live suite checks the original demo and both balances against the snapshot. It submits explicit synthetic assessments only to the separate control fixture, or verifies that fixture's settled state on later runs. A checkout without a pre-upgrade snapshot skips the legacy scenario and still runs all other live scenarios.

### Limitations

The local network relies on both peers for valid writes. Missing assessments or review decisions, and a receiver at its balance cap, can leave funds reserved. There is no reservation expiry or administrative settlement path. Authorized member roles have access to shared synthetic records, and account and payment lists are bounded by the peer's query limit. See [the architecture](architecture.md#trust-and-failure-assumptions) for evidence integrity and trust assumptions.

## Phase 3 projection and API

From the repository root, with PostgreSQL and Fabric running:

~~~bash
npm ci
npm run setup:phase3
npm run db:migrate
bash scripts/fabric/network.sh query
npm run indexer:start -- --once
~~~

The last command backfills all committed blocks present when the stream starts. Use separate terminals for the long-running services.

~~~bash
npm run indexer:start
~~~

~~~bash
npm run dev:backend
~~~

The indexer uses the test network's ordinary Org1 member certificate for block reads. Override its private MSP directory with `LS_INDEXER_MSP_DIR` and set `LS_INDEXER_ORG=2` if using Org2. `.env.phase3` is generated once with file mode `0600` and holds the local demo tokens and database role passwords. Only migrations use the bootstrap PostgreSQL role. The indexer writes projections, and the API can read projections and record off-chain submissions and reports. The default database remains the LedgerShield container on WSL port 5433.

Run the checks and demo after the indexer has started:

~~~bash
npm run indexer:status
npm run indexer:reconcile
npm run demo:api
npm run test:phase3
PYTHONPATH=ml-service ml-service/.venv/bin/python -m unittest discover -s tests/ml -v
npm audit
~~~

The live suite creates uniquely named projection schemas and synthetic valid Fabric payments. It tests rollback and resumption by interrupting an indexer before its checkpoint commits and terminating its isolated test database connection. It deliberately changes one synthetic account projection in a test schema, verifies detection, and restores the read model in a separate replay schema. It retains those schemas for inspection. The HTTP demo requires the existing backend listener on port 3001 and creates fresh synthetic fixtures.

### Safe replay and cutover

Use a new suffix for each rebuild. The following commands create and verify a second projection beside the active one.

~~~bash
export LS_PROJECTION_SCHEMA=ledgershield_projection_rebuild_01
npm run db:migrate
npm run indexer:start -- --once
npm run indexer:status
npm run indexer:reconcile
~~~

The read-only reconciliation command returns exit code 2 if it detects mismatches, and exit code 1 if the projection is behind or the ledger changes during comparison. Verify at a stable ledger tip. To cut over, start the indexer and backend with the same new `LS_PROJECTION_SCHEMA` in their service environments. Keep the original schema for diagnosis. Reports and idempotency records remain in `ledgershield_offchain` and are available from either projection. Press **Ctrl+C** in a service terminal for graceful shutdown.

### Temporal graph interface

`settledEdges` in `backend/src/graph.ts` takes a UTC interval `[from,to)`, a strict `before` ledger position, optional `senderAccountId` or `receiverAccountId`, and a bounded `limit`. Use both account filters for a pair. Page forward using the last edge as the exclusive `after` position. Each result is an individual settled edge with account IDs, organizations, exact amounts, timestamp and commit position. Set `before` to the candidate's reservation position to avoid future-data leakage.

### Local limits

The Fabric Gateway protobuf implementation uses JavaScript numbers for block delivery. The indexer fails on unsafe block-number inputs. PostgreSQL and the API retain exact decimal strings for block positions and amounts. Time-window filters use PostgreSQL microsecond precision, while record timestamps retain Fabric's signed nanoseconds. Reconciliation uses chaincode list calls bounded by the peer's query limit. Report integrity checks and HTTP authentication are documented in the [API guide](api.md).

## Phase 4A experiment and inference

Use the existing CPython 3.14 virtual environment and the updated hash-locked requirements. The experiment runs offline under `.phase4a/`. The [research report](phase4a-research.md#reproduce) shows how to generate the dataset, train and compare the models, test inference, and start the digest-pinned service on the same loopback port 8000.

## Phase 4B live assessments

Use the locally generated Phase 4A graph bundle and bank tokens. Run the additive migration and verify the installed definition from the repository root.

~~~bash
npm run db:migrate
bash scripts/fabric/network.sh query
npm run indexer:reconcile
~~~

Start the indexer in its own terminal if it has stopped.

~~~bash
npm run indexer:start
~~~

Start the backend in another terminal with explicit demo enrollment enabled.

~~~bash
LS_ML_AUTOMATION=1 npm run dev:backend
~~~

Start FastAPI on port 8000 using the [Phase 4A model and token commands](phase4a-research.md#reproduce). For the worker and demo terminals, select the same trusted local artifact.

~~~bash
export LS_ML_AUTOMATION=1
export LS_ML_TRUSTED_MODEL_SHA256="$(jq -r .modelDigest .phase4a/run-v2/graph/manifest.json)"
export LS_ML_MODEL_VERSION="$(jq -r .modelVersion .phase4a/run-v2/graph/manifest.json)"
npm run ml:status
~~~

In ordinary operation, launch `npm run ml:worker` in a separate terminal. It polls durable state and only processes enrolled reservations. Retryable failures back off from one second to 15 seconds. After 20 failures, the worker retains the original report, submission ID and failure code. After resolving the cause, an operator can safely requeue retryable failures with `npm run ml:worker -- --resume <payment-id>`. If the process stops after recording the transaction ID and before Fabric receives the submission, the outcome can remain unknown. Requeueing checks the same transaction ID and authoritative assessment again. A fresh proposal requires definitive evidence of failed endorsement or invalid validation. Permanent integrity and assessor conflicts require investigation. A fail-closed balance-limit rejection leaves the reservation awaiting assessments.

Run the demonstration or live suite with the ordinary worker stopped. The demonstration controls its own worker so it can isolate a service interruption and lose a real Fabric submission response. It selects fixtures with actual pinned model inference, then processes the committed reservation with the real worker. Historical bootstrap payments are labeled fixtures and use explicitly entered synthetic scores. The demo's selected payments illustrate behavior and are separate from the held-out model evaluation.

~~~bash
npm run demo:ml
npm run test:phase4b
~~~

The final stages check original report hashes against Fabric and verify that a modified copy fails. Timing output reports graph retrieval, FastAPI round-trip, feature extraction, forest prediction and elapsed time from the signed reservation timestamp to persisted report verification. Per-bank values and transaction IDs are logged alongside balance snapshots. The live test output is written to the ignored `.phase4b/` directory.

## Phase 5 dashboard

See the [teacher demonstration](teacher-demo.md) for startup and separate bank sessions. Use the existing encrypted Fabric identities and ignored environment files. The additive migration stores observed feature vectors for new reports. The existing 003 migration bytes must match the recorded database checksum.

~~~bash
npm run db:migrate
npm run dev:all
npm run test:frontend
npm run build
~~~

The frontend on `127.0.0.1:5173` proxies same-origin `/api` calls to Express on `127.0.0.1:3001`. Its production build can be served locally with `npm exec -w @ledgershield/frontend -- vite preview`. No tokens belong in Vite variables. The optional browser fixture endpoint needs `LS_BROWSER_DEMO=1`, `LS_ML_AUTOMATION=1`, and the private pinned inference configuration on the backend. The normal payment write requires only automatic assessment to be enabled.

Install and run Playwright with the ordinary worker running:

~~~bash
export PLAYWRIGHT_BROWSERS_PATH="$PWD/.phase5/browsers"
npx playwright install chromium
npm run test:browser
~~~

If Chromium cannot launch due to missing shared libraries, use `npx playwright install-deps chromium` with the permissions appropriate to the host. For an isolated Ubuntu WSL setup, the missing packages can be unpacked into `.phase5/browser-deps` and added to `LD_LIBRARY_PATH` for the test process. Playwright output excludes traces and videos to keep authentication input and headers out of artifacts. The workflow stores synthetic outcomes in `.phase5/live-outcomes.json` and live screenshots under `docs/screenshots`.

The browser suite leaves Fabric records in place. Run it separately from the Phase 4B demonstration and the Phase 3 regression, which reconciles a stable ledger tip. Use fresh synthetic IDs for repeats. The browser failure scenario intercepts a status request to exercise the UI; the Phase 4B live suite tests actual inference unavailability.

## Guided demonstration

Apply migration 005 with `npm run db:migrate` and restart the existing indexer and backend processes to enable the guided health and run lookups. The dashboard opens the guided flow at `/#/guided` after login. `/#/overview` retains direct access to the advanced view. The [teacher demo](teacher-demo.md) covers startup, the credential field, role switches, and the eight steps.

Guided progress is per browser tab and contains step numbers, demo run UUIDs, and review retry counters. Sign in again after refresh. The backend uses the run UUID to recover the original reservation from indexed state. If a crash interrupted preparation before a candidate reservation could be validated, inspect the existing run before replacing it. Switching roles uses a new authenticated session and each decision still goes through Fabric.

~~~bash
export PLAYWRIGHT_BROWSERS_PATH="$PWD/.phase5/browsers"
npm run test:browser -- guided.spec.mjs
LS_CAPTURE_GUIDED=1 npm run test:browser -- guided.spec.mjs
~~~

The live journey creates fresh synthetic transfers. The availability UI test intercepts health responses to exercise degraded and unreachable states without stopping shared services. Screenshot capture writes to `docs/screenshots/guided`. The live test stores synthetic transaction references in the ignored `.phase5b/guided-live.json`.

## Phase 6 research runs

Follow the [research reproduction commands](research/phase6/README.md#reproduce). Run the bounded ledger benchmark on the existing local test network during a quiet period, with the ordinary assessment worker running. Use a new output directory for each run. ML model fitting for Phase 6 occurs entirely offline after the timed ledger run. The dashboard reads the checked-in aggregate artifact snapshot and online service probes separately.
