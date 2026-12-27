# Teacher demonstration

LedgerShield is an academic banking simulation using pseudonymous accounts, generated transaction history, and the existing local Hyperledger Fabric network. The review walkthrough uses two independent reviewer credentials.

## Start the services

Run from the repository root with the existing Fabric network and LedgerShield PostgreSQL container running.

~~~bash
npm ci
npm run db:migrate
bash scripts/fabric/network.sh query
~~~

Start the indexer from its own terminal if it is stopped.

~~~bash
npm run indexer:start
~~~

Start FastAPI from its own terminal using the existing local graph model and private bank inference tokens.

~~~bash
set -a
. ./.env.ml
set +a
export LS_ML_MODEL_DIR="$PWD/.phase4a/run-v2/graph"
export LS_ML_TRUSTED_MODEL_SHA256="$(jq -r .modelDigest "$LS_ML_MODEL_DIR/manifest.json")"
ml-service/.venv/bin/python -m uvicorn ledgershield_ml.main:app --app-dir ml-service --host 127.0.0.1 --port 8000
~~~

In each of the backend and worker terminals, set the same model pin. Apply the demo flag only to the backend terminal.

~~~bash
export LS_ML_AUTOMATION=1
export LS_ML_TRUSTED_MODEL_SHA256="$(jq -r .modelDigest .phase4a/run-v2/graph/manifest.json)"
export LS_ML_MODEL_VERSION="$(jq -r .modelVersion .phase4a/run-v2/graph/manifest.json)"
~~~

~~~bash
LS_BROWSER_DEMO=1 node --env-file=.env --env-file=.env.phase3 --env-file=.env.ml backend/dist/server.js
~~~

~~~bash
npm run ml:worker
~~~

~~~bash
npm run dev:all
~~~

Use existing services if they are already running. `npm run dev:all` checks the loopback Express and FastAPI listeners and starts or reuses Vite. It leaves the indexer and assessment worker under their own service terminals. If the projection is behind, wait for `npm run indexer:status` to show zero lag.

## Walkthrough

1. Open [LedgerShield](http://127.0.0.1:5173) in three private sessions or separate profiles. Sign in as the Bank A payment operator and as a reviewer from each of the two banks. Obtain the configured credentials privately from the local demo administrator.
2. In the Bank A operator session, open **Live Demo** and prepare **Normal ML-scored payment**. Synthetic bootstrap transfers are labeled separately. Open the resulting payment and inspect both committed bank attestations, report hashes and the final Fabric decision.
3. Prepare **Suspicious payment review**. Open the indexed hold in **Review Queue**, inspect the historical graph, and compare it with the observed indicators.
4. Approve as Bank A with a reason code. Show that the payment remains held. Open the same payment as Bank B, approve, and wait for the committed settled state. The operator’s scenario card shows before-and-latest balances for both demo accounts.
5. Prepare **Suspicious payment rejection**. Reject as either participating reviewer with a reason code. Compare the final settled balances and released reservation with the before values.
6. Open a verified bank report. Use **Verify report**, then **Test modified copy**. Copy the committed Fabric hash and the associated attestation transaction ID for audit.
7. Open **ML Analytics** for the 3,000-payment independently seeded synthetic holdout. Discuss the false negatives at the operational threshold and the difference between offline evaluation and live scores.
8. Open **System Health** to show separate peer observations, the chaincode definition, the indexer checkpoint, model metadata and worker status.

The model chooses actual scores. If the fixture falls on the unexpected side of the threshold, show the observed committed outcome and select another fixture after the cooldown. Browser preparation is serialized and limited to the local Bank A payment operator. Reviewer decisions use the normal reviewer API. A separate terminal-based outage scenario remains in `npm run demo:ml`; stop the ordinary worker before running that command.

## Screenshots

| Screen | Live screenshot |
| --- | --- |
| Overview | [Overview](screenshots/overview.png) |
| Payment and risk details | [Payment details](screenshots/payment-detail.png) |
| Historical graph | [Money flow](screenshots/money-flow.png) |
| Compliance alert | [Fraud alerts](screenshots/fraud-alerts.png) |
| Reviewer workflow | [Review portal](screenshots/review-portal.png) |
| Fabric audit | [Ledger explorer](screenshots/ledger-explorer.png) |
| Synthetic experiment | [ML analytics](screenshots/ml-analytics.png) |
| Service monitoring | [System health](screenshots/system-health.png) |
