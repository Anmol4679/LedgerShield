# LedgerShield chaincode

The Phase 2A contract manages synthetic INR accounts and reserves funds for proposed payments. The directory is a standalone Fabric Node chaincode package with pinned dependencies and its own lockfile. Build it with `npm --prefix chaincode ci` and `npm --prefix chaincode run build` from the repository root.

See the [architecture](../docs/architecture.md) for state and authorization rules and [development setup](../docs/development-setup.md#fabric-phase-2a) for deployment and testing.
