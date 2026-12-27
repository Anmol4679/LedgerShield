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

Run `npm run demo:payments` on the deployed local network to verify low-risk settlement, dual approval and rejection with reservation release. The demo uses explicitly labeled synthetic scores.

- [Development setup](docs/development-setup.md) covers installation, startup, shutdown, checks and pgAdmin.
- [Architecture](docs/architecture.md) defines ledger authority, organization identities and payment transitions.
- [Roadmap](docs/roadmap.md) sets weekly milestones and evaluation criteria.

## Repository

| Directory | Responsibility |
| --- | --- |
| `chaincode/` | Standalone TypeScript Fabric contract and npm lockfile |
| `backend/` | Express API and PostgreSQL readiness |
| `ml-service/` | FastAPI application and locked Python dependencies |
| `frontend/` | React and Vite starter |
| `infrastructure/` | LedgerShield PostgreSQL Compose project |
| `scripts/` | Local setup, Fabric lifecycle, CA enrollment and Gateway demonstration |
| `tests/` | Service checks, contract unit tests and live Fabric integration tests |
| `docs/` | Architecture, roadmap and development instructions |
