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

## Fabric Phase 2A

Use the running Fabric 2.5 test network with its two peers, orderer, Fabric CAs and existing enrolled CA registrars. Run these commands from the LedgerShield repository root in WSL with Node.js 22, Docker daemon access, `jq`, OpenSSL and `flock`. The default samples directory is `$HOME/projects/fabric-dev/fabric-samples`. Set `FABRIC_SAMPLES_DIR` if your installation is elsewhere.

```bash
npm ci
bash scripts/fabric/network.sh ready
bash scripts/fabric/network.sh channel
bash scripts/fabric/identities.sh
bash scripts/fabric/network.sh deploy
bash scripts/fabric/network.sh query
```

`ready` queries `basic` on `mychannel` through both peers. The channel command uses the official Raft channel helper from a private working directory. Deployment compiles the standalone TypeScript package, stages only the compiled contract and npm package files, and uses the Fabric lifecycle CLI to install, approve and commit it. The query command verifies version `1.0.0`, sequence `1` and the committed `AND('Org1MSP.peer','Org2MSP.peer')` policy independently on both peers. Re-running these commands reuses the existing channel and matching definition. Changes to deployed code require a deliberate lifecycle upgrade. [Fabric lifecycle](https://hyperledger-fabric.readthedocs.io/en/release-2.5/chaincode_lifecycle.html)

The enrollment script uses the existing CA registrar MSPs to provision four role certificates per bank. Its default identity directory is the ignored `.fabric/identities` directory, with mode `0700`. For a custom path, set `LEDGERSHIELD_IDENTITY_DIR` beneath `.fabric` or outside the checkout. Keep the directory private and retain it across runs. The script reuses a valid local MSP and preserves partially enrolled artifacts for diagnosis. The Gateway tooling uses TLS and can override the local peer addresses with `LEDGERSHIELD_ORG1_PEER_ENDPOINT` and `LEDGERSHIELD_ORG2_PEER_ENDPOINT`.

### Test and demonstrate

```bash
npm --prefix chaincode ci
npm run test:chaincode
npm run test:fabric
npm run seed:fabric
```

`npm run test:fabric` sends real Gateway requests using the CA-enrolled clients and verifies commit validation, peer reads, the reservation event and competing requests endorsed against the same starting balance. Fixtures have unique synthetic IDs and remain in ledger history. `npm run seed:fabric` creates an account at each bank, commits a 30,000-paise reservation and prints both accounts before and after. Use `npm run seed:fabric -- --accounts-only` to seed only the two accounts.

### Limitations and Phase 2B

Phase 2A leaves funds reserved in `AWAITING_ASSESSMENTS`. The assessment, hold, settlement, rejection and reservation release transitions are future work. The authorized member roles can see shared synthetic records. The list APIs are limited by the peer's total query limit, and the test network relies on both peers for write endorsement. Phase 2B should add tests for organization-bound attestations, policy version binding, and atomic settlement or reservation release under concurrent decisions.
