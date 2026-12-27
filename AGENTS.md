# LedgerShield development instructions

## Scope and sequence

- Follow the phase specified by the user and consult [the roadmap](docs/roadmap.md) before adding cross-phase features.
- Phase 1 establishes repository tooling, isolated PostgreSQL, service health checks and a frontend starter. Introduce payment chaincode, Gateway integration, graph features, model training and dashboard workflows in their assigned phases.
- Use synthetic financial data. Treat the research contribution as a hypothesis and report experimental results only after evaluation.

## Architecture and invariants

- Map `Org1MSP` to Bank A and `Org2MSP` to Bank B. Use Hyperledger Fabric for real ledger integration and `@hyperledger/fabric-gateway` for Node.js connectivity.
- Keep balances, reservations, payment states, attestations and review decisions authoritative in Fabric. PostgreSQL holds derived graph and dashboard data and off-chain reports.
- Keep TypeScript chaincode deterministic. Compute graph features and risk scores off-chain and bind attestations to authenticated Fabric client identities. Verify reviewer roles and organization inside chaincode.
- Require both assessments before initial settlement. Reserve funds before settlement and hold high-risk payments. Require one authorized approval from each bank for held payments. Rejecting releases the reservation without settling.
- Give the simulated regulator read-only access. Report committed ledger outcomes and track events idempotently.
- Keep the scope permissioned and account-based. Exclude Ethereum, Solidity, EVM, tokens, cryptocurrencies and substitute in-memory ledgers.

## Local environment and verification

- Verify the current working tree, installed versions, ports and Docker connectivity before changes that depend on them. Preserve the existing Fabric test network, samples checkout and Windows PostgreSQL service.
- Keep database credentials, authentication tokens, enrollment credentials, private keys and Fabric identities outside tracked files and command output. Use ignored local configuration and safe examples.
- Do not modify official Fabric samples, invoke `network.sh down`, or delete containers, volumes, crypto material, databases or existing project files without approval. Use the LedgerShield Compose project for its PostgreSQL service.
- Use the root npm workspace lockfile and the hash-locked Python dependencies. Document repeatable startup and verification in [development setup](docs/development-setup.md).
- Run applicable builds, tests and service checks. Report failures and checks that were unavailable. Avoid forced audit fixes, external paid services, and automatic commits or pushes.
