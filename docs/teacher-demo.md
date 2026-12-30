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

## Sign in

Open [the local dashboard](http://127.0.0.1:5173/) and start as the **Bank A payment operator**. The form has one field, **Demo access token**. Open the ignored `.env.phase3` file privately in a local editor and paste only the configured value for your role. Click **Sign in**. The API identifies your bank and role.

| When | Value to enter into **Demo access token** |
| --- | --- |
| Prepare any guided fixture | Value of `LS_TOKEN_ORG1_PAYMENT_OPERATOR` |
| Record Bank A’s approval or rejection | Value of `LS_TOKEN_ORG1_REVIEWER` |
| Record Bank B’s approval or rejection | Value of `LS_TOKEN_ORG2_REVIEWER` |

For Advanced Dashboard, the Bank B payment operator uses `LS_TOKEN_ORG2_PAYMENT_OPERATOR`. The account administrators use `LS_TOKEN_ORG1_ACCOUNT_ADMIN` and `LS_TOKEN_ORG2_ACCOUNT_ADMIN`. Risk assessors use `LS_TOKEN_ORG1_RISK_ASSESSOR` and `LS_TOKEN_ORG2_RISK_ASSESSOR`. This local configuration has no separate auditor login.

Open the file in a read-only editor from a private WSL terminal. In Nano, use **Ctrl+W** to find the variable in the table and **Ctrl+X** to exit.

~~~bash
nano --view .env.phase3
~~~

Enter the value in **Demo access token**. If you are projecting the screen, retrieve the value before sharing it. Keep using the same browser tab when the wizard asks you to switch roles. The sign-in clears the previous bearer token from memory and preserves the step and run references. A refresh prompts you to sign in again. Use the role shown for the current step, then choose **Resume demonstration**. To demonstrate with separate browser profiles, use **Advanced Dashboard → Live Demo** and open the same indexed payment in each reviewer’s **Review Queue**.

## Guided walkthrough

1. **System verification.** Select **Check System**. Continue when Fabric, PostgreSQL, Express, the FastAPI model, the indexer, and the assessment worker are online. Follow the message beside an unavailable service and check again.
2. **Normal payment.** Select **Initiate normal payment**. Wait for the reservation, both scores, the Fabric decision, and updated balances. The displayed references open for copying.
3. **Suspicious payment.** Select **Initiate suspicious payment**. Point out the 6,000 cutoff, both scores, the indicators and the compliance alert. A hold reserves funds and leaves the receiver’s settled balance intact.
4. **Money flow visualization.** Select **Load historical graph**. The dashed arrow is the candidate. Select a historical edge to see the settled amount and timestamp. Use the controls to zoom, fit or reset.
5. **Dual-bank approval.** Choose **Switch to Bank A reviewer**, sign in, and approve. Show that the reservation is still present. Switch to Bank B reviewer in the same tab and approve. Wait for Fabric’s settlement and the updated balances.
6. **Payment rejection.** Switch back to the Bank A payment operator and select **Prepare rejection payment**. When held, switch to the required reviewer and reject. Compare the released reservation with the unchanged settled balances.
7. **Blockchain integrity verification.** Select **Verify report and modified copy**. Compare the original and modified hashes with the committed digest. The change stays in the browser copy.
8. **Research results and conclusion.** Compare the two models on the independent synthetic holdout. Discuss the missed suspicious payments and the recorded references in the summary. Select **Finish demonstration**.

The model produces the displayed scores. If a suspicious fixture settles, show the observed result and use the fresh fixture action after cooldown. Synthetic bootstrap transfers are prepared through the existing fixture workflow and have synthetic manual attestations. Candidate payments use live inference. **Restart demonstration** starts a fresh guided session and keeps existing ledger records. **Advanced Dashboard** opens the full analytics, audit, and system modules at any time.

For a separate outage exercise, use the documented terminal workflow `npm run demo:ml`. Pause the ordinary assessment worker first as described in the [development guide](development-setup.md#phase-4b-live-assessments).

## Example from the verified browser run

| Payment | Bank A and Bank B scores | Fabric result |
| --- | --- | --- |
| `syn-ml-0598dfd17c3841-pay` | 4,292 each | ₹200 settled. Bank A went from ₹4,000 to ₹3,800 and Bank B from ₹6,800 to ₹7,000. |
| `syn-ml-fc55f207edff43-pay` | 7,350 each | ₹200 remained reserved after Bank A approved. Bank B’s approval settled the payment. |
| `syn-ml-584825efdefd43-pay` | 7,350 each | Rejection released ₹200. Settled balances remained ₹4,200 and ₹3,790. |

Both Fabric peers returned the listed outcomes, balances, and assessment hashes. The original report matched the assessment hash read from Fabric. The modified browser copy had a different SHA-256 digest. The final screen includes the transaction references. Run `npm run test:browser -- guided.spec.mjs` to generate fresh examples and record their full identifiers in the local `.phase5b/guided-live.json` file.

## Guided screenshots

| Screen | Live browser capture |
| --- | --- |
| System verification | [Laptop, light](screenshots/guided/01-verification-light.png) |
| Normal payment | [Laptop, light](screenshots/guided/02-normal-light.png) |
| Suspicious payment | [Laptop, light](screenshots/guided/03-suspicious-light.png) |
| Historical graph | [Laptop, light](screenshots/guided/04-graph-light.png) |
| First approval | [Laptop, light](screenshots/guided/05-review-light.png) |
| Rejected payment | [Laptop, light](screenshots/guided/06-rejection-light.png) |
| Integrity verification | [Laptop, dark](screenshots/guided/07-integrity-dark.png) |
| Research results | [Laptop, dark](screenshots/guided/08-research-dark.png) |
| Service check | [Phone, light](screenshots/guided/09-mobile-light.png) |
| Controlled availability test | [Phone, dark](screenshots/guided/10-mobile-dark-unavailable.png) |
| Report integrity | [Phone, dark](screenshots/guided/11-mobile-integrity-dark.png) |

## Advanced Dashboard screenshots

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
