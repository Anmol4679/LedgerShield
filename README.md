# LedgerShield

LedgerShield is an academic prototype for reviewing potentially suspicious interbank payments before they settle. It connects a two-bank Hyperledger Fabric network, a temporal graph risk model, and a browser dashboard. The project uses synthetic accounts, payments, and risk labels for Distributed Ledger Technology (BACSE339).

[Quick start](#quick-start) · [Browser demo](#browser-demo) · [Research results](#research-results) · [Documentation](#documentation)

![LedgerShield dashboard showing payment activity, status distribution, and compliance alerts](docs/screenshots/overview.png)

## How it works

Bank A uses `Org1MSP` and Bank B uses `Org2MSP`. A payment begins by reserving the sender's funds on Fabric. For a payment enrolled in automatic assessment, the worker retrieves the settled transaction history available before that reservation. The FastAPI service scores it with the pinned graph-enhanced Random Forest, and each bank submits an authenticated assessment with a hash of its off-chain report.

- **Automatic settlement.** Fabric settles when both bank scores are below the configured cutoff of **6,000 out of 10,000**.
- **Hold and review.** If either score meets or exceeds the cutoff, Fabric keeps the funds reserved. One reviewer from each bank must approve the payment before it can settle.
- **Rejection.** Either bank's reviewer can reject a held payment. Fabric releases the reservation without transferring the funds.
- **Audit.** The dashboard displays committed ledger events, historical money flows, and report verification against Fabric. A missing assessment leaves the payment awaiting a decision.

The two banks use separate Fabric identities and share the same model and authorized historical context. Matching scores are expected. Fabric is authoritative for balances and payment decisions. PostgreSQL provides the dashboard's derived read model and stores off-chain reports.

~~~mermaid
flowchart LR
    UI["React dashboard"] <-->|"Authenticated requests"| API["Express API"]
    API <-->|"Transactions and validation status"| Fabric["Hyperledger Fabric"]
    Fabric -->|"Validated blocks"| Indexer["Block indexer"]
    Indexer --> PG["PostgreSQL projection and reports"]
    PG --> API
    PG <-->|"Reservation history and reports"| Worker["Assessment worker"]
    Worker <-->|"Historical graph and risk score"| ML["FastAPI and Random Forest"]
    Worker -->|"Two bank attestations"| Fabric
~~~

## Quick start

Run these commands in Bash from the LedgerShield checkout unless a command changes directory. On Windows, use Ubuntu WSL2 with Docker Desktop integration. The tested toolchain is Node.js **22.12 or newer in the 22.x line**, npm **10**, CPython **3.14** with `venv`, Docker with Compose, Hyperledger Fabric **2.5.17**, and Fabric CA **1.5.15**. Install Git, `curl`, `jq`, OpenSSL, and `flock`. The first setup downloads dependencies, Fabric images, and binaries.

### 1. Install dependencies and generate local configuration

Skip the clone if you already have the project.

~~~bash
mkdir -p "$HOME/projects"
git clone https://github.com/Anmol4679/LedgerShield.git ~/projects/LedgerShield
cd ~/projects/LedgerShield
npm ci
python3.14 -m venv ml-service/.venv
ml-service/.venv/bin/python -m pip install --require-hashes --only-binary=:all: -r ml-service/requirements.lock
npm run setup:env
npm run setup:phase3
node scripts/setup-ml-env.mjs
~~~

The setup commands generate private local files `.env`, `.env.phase3`, and `.env.ml`, and reuse existing files. Keep them private. The Compose database uses the password in `.env`, so retain that file with an initialized database volume.

### 2. Prepare Fabric and PostgreSQL

The default Fabric samples path is `$HOME/projects/fabric-dev/fabric-samples`. If yours differs, export `FABRIC_SAMPLES_DIR` in every terminal that runs Fabric commands, the API, the indexer, or the worker.

For an **existing LedgerShield network**, confirm the deployed definition and enroll or reuse application identities.

~~~bash
bash scripts/fabric/network.sh query
bash scripts/fabric/identities.sh
~~~

The query should verify **LedgerShield 1.1.0, sequence 2** and both peer organizations. For an existing LedgerShield **1.0.0, sequence 1** deployment, follow the [upgrade procedure](docs/development-setup.md#fabric-phase-2b). For a clean machine, complete the one-time bootstrap below.

<details>
<summary>First-time Fabric bootstrap for an empty local test network</summary>

Follow the [official Fabric installation guide](https://hyperledger-fabric.readthedocs.io/en/release-2.5/install.html) to download Fabric Samples, Docker images, and CLI binaries with Fabric 2.5.17 and Fabric CA 1.5.15. Install them at the default samples path or set `FABRIC_SAMPLES_DIR`.

Run this block only on a fresh test network. If the sample network already has `mychannel` and the `basic` contract, proceed to the project channel setup. [Fabric test network guide](https://hyperledger-fabric.readthedocs.io/en/release-2.5/test_network.html)

~~~bash
export FABRIC_SAMPLES_DIR="${FABRIC_SAMPLES_DIR:-$HOME/projects/fabric-dev/fabric-samples}"
(
  cd "$FABRIC_SAMPLES_DIR/test-network"
  ./network.sh up createChannel -ca -c mychannel
  ./network.sh deployCC -c mychannel -ccn basic \
    -ccp ../asset-transfer-basic/chaincode-javascript -ccl javascript
)
~~~

From the LedgerShield root, create the separate project channel. The maintained upgrade script expects a sequence-1 definition. Extract that release's chaincode and deployment script into the ignored `.fabric` directory, then deploy and upgrade without switching the current checkout.

~~~bash
bash scripts/fabric/network.sh channel
mkdir -p .fabric
bootstrap_dir="$(mktemp -d "$PWD/.fabric/phase2a.XXXXXX")"
git archive 1d6a7b1 chaincode scripts/fabric | tar -x -C "$bootstrap_dir"
bash "$bootstrap_dir/scripts/fabric/network.sh" deploy
bash scripts/fabric/network.sh upgrade
bash scripts/fabric/network.sh query
bash scripts/fabric/identities.sh
~~~

Resume below once both peers report sequence 2. The browser demo prepares synthetic accounts and history when you launch a scenario.

</details>

Start the database and apply migrations. PostgreSQL binds to loopback port **5433**.

~~~bash
docker compose --env-file .env -f infrastructure/compose.yaml up -d --no-recreate --wait --wait-timeout 90
npm run db:migrate
~~~

### 3. Prepare the local graph model

If you already have the trusted graph bundle in `.phase4a/run-v2/graph`, reuse it. For a fresh checkout, generate the synthetic data and train the reproducible Phase 4A models offline. The full run also generates the evaluation artifacts used by **ML Analytics**.

~~~bash
export PYTHONPATH=ml-service
ml-service/.venv/bin/python -m ledgershield_ml.experiment generate --output .phase4a/payments.csv
ml-service/.venv/bin/python -m ledgershield_ml.experiment train \
  --dataset .phase4a/payments.csv --output .phase4a/run-v2
~~~

Select a model digest from a trusted, locally generated bundle. [Model training and reproducibility details](docs/phase4a-research.md#reproduce)

### 4. Start the application

Run each block in a **separate terminal** from the repository root. Reuse any services already running with the required configuration.

**Terminal 1 · Fabric indexer**

~~~bash
npm run indexer:start
~~~

**Terminal 2 · FastAPI inference**

~~~bash
set -a
. ./.env.ml
set +a
export LS_ML_MODEL_DIR="$PWD/.phase4a/run-v2/graph"
export LS_ML_TRUSTED_MODEL_SHA256="$(jq -er .modelDigest "$LS_ML_MODEL_DIR/manifest.json")"
ml-service/.venv/bin/python -m uvicorn ledgershield_ml.main:app \
  --app-dir ml-service --host 127.0.0.1 --port 8000
~~~

**Terminal 3 · Express API**

~~~bash
export LS_ML_TRUSTED_MODEL_SHA256="$(jq -er .modelDigest .phase4a/run-v2/graph/manifest.json)"
export LS_ML_MODEL_VERSION="$(jq -er .modelVersion .phase4a/run-v2/graph/manifest.json)"
LS_ML_AUTOMATION=1 LS_BROWSER_DEMO=1 node --env-file=.env --env-file=.env.phase3 \
  --env-file=.env.ml backend/dist/server.js
~~~

Enable `LS_BROWSER_DEMO=1` for the synthetic browser scenarios. The migration command builds the backend. If you skip migrations on an existing database, build it with `npm run build --workspace @ledgershield/backend` before starting the API.

**Terminal 4 · Assessment worker**

~~~bash
export LS_ML_TRUSTED_MODEL_SHA256="$(jq -er .modelDigest .phase4a/run-v2/graph/manifest.json)"
export LS_ML_MODEL_VERSION="$(jq -er .modelVersion .phase4a/run-v2/graph/manifest.json)"
LS_ML_AUTOMATION=1 npm run ml:worker
~~~

**Terminal 5 · React dashboard**

~~~bash
npm run dev:frontend
~~~

Open [http://127.0.0.1:5173](http://127.0.0.1:5173). In another terminal, verify that the model is loaded, the indexer is caught up, and the worker is responding.

~~~bash
curl -fsS http://127.0.0.1:3001/health
curl -fsS http://127.0.0.1:8000/v1/models | jq '{available, modelVersion}'
npm run indexer:status
npm run ml:status
~~~

Look for `available: true`, `caughtUp: true`, and a recent worker heartbeat. **System Health** displays the same service information in the browser.

If a service cannot bind its port, check the existing listener with `npm run check:ports`. Use **Ctrl+C** to stop an application process. The [development guide](docs/development-setup.md) covers database shutdown, pgAdmin, and troubleshooting.

## Browser demo

Open `.env.phase3` privately in a local editor and paste the value for your role into the sign-in form.

| Session | Credential name in `.env.phase3` | Demo action |
| --- | --- | --- |
| Bank A payment operator | `LS_TOKEN_ORG1_PAYMENT_OPERATOR` | Prepare and initiate synthetic scenarios |
| Bank A reviewer | `LS_TOKEN_ORG1_REVIEWER` | Inspect and review held payments |
| Bank B reviewer | `LS_TOKEN_ORG2_REVIEWER` | Review as the other bank |

1. Sign in as the Bank A operator and open **Live Demo**. Prepare **Normal ML-scored payment**, then open the payment to see its reservation, two attestations, reports, and Fabric outcome.
2. Prepare **Suspicious payment review**. If the model places the payment on hold, open it in **Review Queue**. Approve as Bank A, confirm that the amount is still reserved, then approve as Bank B in a separate browser profile or private window.
3. Prepare **Suspicious payment rejection**. On a held payment, reject as either participating bank and check that the reservation is released and the settled balances stay the same.
4. Open a report on the payment detail page. Use **Verify report** and **Test modified copy** to see the original hash verify and the altered copy fail.

The demo shows the actual model score and Fabric decision for every run. For the full walkthrough and screenshots, see the [teacher demo guide](docs/teacher-demo.md).

## Research results

At the operational cutoff, the Phase 6 graph-enhanced forest achieved **0.377 average precision** and **36.2% recall** on a new 3,000-payment synthetic holdout, compared with **0.284 average precision** and **19.0% recall** for the transaction-only forest. The graph model still missed **377 of 591** labeled suspicious payments. In the single-host benchmark, throughput rose from **0.486** to **3.765** validated transactions per second as concurrency increased from one to eight clients. These results apply to the recorded synthetic dataset and local deployment. [Phase 6 evaluation and reproducible commands](docs/research/phase6/README.md)

## Documentation

| Start here | What's inside |
| --- | --- |
| [Architecture](docs/architecture.md) | Fabric endorsement, payment states, risk attestations, and ledger authority |
| [Development setup](docs/development-setup.md) | Installation, lifecycle upgrades, tests, project services, and pgAdmin |
| [Frontend user guide](docs/frontend-user-guide.md) | Accounts, payments, report verification, and review permissions |
| [REST API](docs/api.md) | Authentication, idempotency, outcomes, and report integrity |
| [Threat model](docs/research/phase6/threat-model.md) | Trust assumptions and verified security scenarios |
| [Literature matrix](docs/research/phase6/literature.md) | Related work, proposed contribution, and supporting evidence |
| [Roadmap](docs/roadmap.md) | MVP milestones and research work |

The main implementation lives in `chaincode/` (Fabric contract), `backend/` (API, indexer, and worker), `ml-service/` (modeling and inference), and `frontend/` (dashboard). Compose configuration lives in `infrastructure/`, with verification tools in `scripts/` and `tests/`.

## Team

| Member | Student ID |
| --- | --- |
| Anmol Saluja | 25BCE1332 |
| Aryan Raghuwanshi | 25BCE5544 |
| Tanveer Singh Ajmani | 25BCE5005 |
