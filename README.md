# LedgerShield

LedgerShield is a research prototype for interbank payment security in Distributed Ledger Technology (BACSE339). The project will evaluate whether graph-derived risk assessments from two banks can support blockchain-enforced holds and joint approval before settlement.

The four-week MVP uses Hyperledger Fabric, TypeScript chaincode, an Express backend with Fabric Gateway, a FastAPI risk service, PostgreSQL and a React frontend. An optional four-week extension evaluates the proposed contribution with synthetic data.

## Team

| Member | Student ID |
| --- | --- |
| Anmol Saluja | 25BCE1332 |
| Aryan Raghuwanshi | 25BCE5544 |
| Tanveer Singh Ajmani | 25BCE5005 |

## Phase 1

The local foundation includes an isolated PostgreSQL 16 database, an Express readiness endpoint, a FastAPI health endpoint and a Vite starter. The payment contract, graph pipeline and reviewer workflows are scheduled in later phases.

- [Development setup](docs/development-setup.md) covers installation, startup, shutdown, checks and pgAdmin.
- [Architecture](docs/architecture.md) defines ledger authority, organization identities and payment transitions.
- [Roadmap](docs/roadmap.md) sets weekly milestones and evaluation criteria.

## Repository

| Directory | Responsibility |
| --- | --- |
| `chaincode/` | Fabric contract workspace for Phase 2 |
| `backend/` | Express API and PostgreSQL readiness |
| `ml-service/` | FastAPI application and locked Python dependencies |
| `frontend/` | React and Vite starter |
| `infrastructure/` | LedgerShield PostgreSQL Compose project |
| `scripts/` | Local credential initialization and port checks |
| `tests/` | Backend and ML service health tests |
| `docs/` | Architecture, roadmap and development instructions |
