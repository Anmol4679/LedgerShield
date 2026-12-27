# LedgerShield chaincode

The Phase 2B contract manages synthetic INR accounts, reserves funds, records one risk assessment per participating bank and enforces settlement or review. The directory is a standalone Fabric Node chaincode package with pinned dependencies and its own lockfile. Build it with `npm --prefix chaincode ci` and `npm --prefix chaincode run build` from the repository root.

See the [architecture](../docs/architecture.md) for state and authorization rules and [development setup](../docs/development-setup.md#fabric-phase-2b) for upgrade and testing.
