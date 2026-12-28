# LedgerShield

LedgerShield is a research prototype for interbank payment security in Distributed Ledger Technology (BACSE339). The project will evaluate whether graph-derived risk assessments from two banks can support blockchain-enforced holds and joint approval before settlement.

The four-week MVP uses Hyperledger Fabric, TypeScript chaincode, an Express backend with Fabric Gateway, a FastAPI risk service, PostgreSQL and a React frontend. An optional four-week extension evaluates the proposed contribution with synthetic data.

## Team

| Member | Student ID |
| --- | --- |
| Anmol Saluja | 25BCE1332 |
| Aryan Raghuwanshi | 25BCE5544 |
| Tanveer Singh Ajmani | 25BCE5005 |

## Current scope

Phase 1 provides PostgreSQL 16, Express and FastAPI health endpoints, and a Vite starter. Phase 2A added synthetic accounts and atomic reservations on the dedicated `ledgershield` channel. Phase 2B upgrades the contract to `1.1.0` at sequence `2` and adds independent risk attestations, policy-driven settlement and dual-bank review of held payments.

Phase 3 indexes validated Fabric blocks into PostgreSQL and exposes authenticated payment, audit and alert APIs. The projection preserves ledger order for future temporal graph work. Run `npm run demo:api` with the local API and indexer running to exercise automatic settlement, dual approval and rejection through HTTP.

Phase 4A adds an offline temporal graph experiment and a loopback inference API. The experiment compares transaction-only and graph-enhanced Random Forests on a reproducible synthetic dataset. [Phase 4A research report and reproduction commands](docs/phase4a-research.md)

Phase 4B connects opt-in synthetic reservations to the pinned graph model through a durable assessment worker. Each bank stores a verified report before attesting with its own Fabric identity. The demonstration exercises settlement, hold, review, inference interruption and report integrity. [Phase 4B setup and demo](docs/development-setup.md#phase-4b-live-assessments)

- [Development setup](docs/development-setup.md) covers installation, startup, shutdown, checks and pgAdmin.
- [Architecture](docs/architecture.md) defines ledger authority, organization identities and payment transitions.
- [Roadmap](docs/roadmap.md) sets weekly milestones and evaluation criteria.
- [REST API](docs/api.md) documents authentication, filters, outcomes and report integrity.

## Repository

| Directory | Responsibility |
| --- | --- |
| `chaincode/` | Standalone TypeScript Fabric contract and npm lockfile |
| `backend/` | Express API, Fabric block indexer, PostgreSQL migrations and reconciliation |
| `ml-service/` | FastAPI inference, temporal graph features, offline experiments and locked Python dependencies |
| `frontend/` | React and Vite starter |
| `infrastructure/` | LedgerShield PostgreSQL Compose project |
| `scripts/` | Local setup, Fabric lifecycle, CA enrollment and Gateway demonstration |
| `tests/` | Service checks, contract unit tests and live Fabric integration tests |
| `docs/` | Architecture, roadmap and development instructions |


## Phase 5 browser dashboard

Open [LedgerShield](http://127.0.0.1:5173) after startup. Use the [development guide](docs/development-setup.md#phase-5-dashboard) to bring up the local services, then follow the [teacher demo](docs/teacher-demo.md) for a live ML payment, separate bank reviews, report verification and screenshots. The [user guide](docs/frontend-user-guide.md) covers everyday navigation and role restrictions.

## Phase 6 research evaluation

The [Phase 6 report](docs/research/phase6/README.md) documents the local Fabric benchmark, independent synthetic ML holdout, ablations and validation threshold sweep. [Security evidence](docs/research/phase6/threat-model.md) and the [literature matrix](docs/research/phase6/literature.md) distinguish the proposed contribution from prior work. Open the recorded result panels under **ML Analytics** and **System Health**, or follow the [research teacher demo](docs/research/phase6/teacher-demo.md).
