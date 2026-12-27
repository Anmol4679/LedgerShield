# Roadmap

## Four-week MVP

| Week | Deliverable | Completion criteria |
| --- | --- | --- |
| 1 | Audit the existing Fabric and WSL environment. Scaffold the monorepo and run PostgreSQL 16, Express, FastAPI and the React starter. | Lockfiles install cleanly. Builds and health tests pass. Verify the database from WSL and document startup and pgAdmin. |
| 2 | Implement synthetic accounts, certificate-backed bank roles and reservations on the dedicated LedgerShield channel in Phase 2A. Implement organization-bound attestations and guarded payment transitions in Phase 2B. | Verify authorization, atomic reservations and MVCC conflicts on both peers in Phase 2A. Verify assessment, settlement, hold, rejection and dual approval in Phase 2B. |
| 3 | Project committed events into PostgreSQL, build a temporal NetworkX graph and generate synthetic scenarios. Train Logistic Regression and Random Forest baselines. Wire independent Bank A and Bank B attestations to Fabric. | Produce repeatable graph features and cross-bank traces. Demonstrate that both assessments are required and that a high score triggers a pre-settlement hold. Restart the projection and verify replay without duplicates. |
| 4 | Add reviewer and regulator views, hold alerts, review actions, tracing and audit lookup. Prepare demo and academic report. | An end-to-end demonstration covers all eight core features, including unauthorized access checks and both final outcomes for held payments. Publish a reproducible synthetic evaluation protocol and record known limitations. |

## Optional four-week research extension

| Week | Deliverable | Completion criteria |
| --- | --- | --- |
| 5 | Prepare seeded synthetic scenarios with cross-bank patterns and a chronological evaluation split. | Version the generation parameters, labels, graph cutoff, split and baseline feature sets. Test for temporal leakage and data duplication. |
| 6 | Compare transaction-only features with graph-derived features for both models. Study model disagreement and thresholds for the two banks. | Report precision, recall, PR-AUC, false holds and approvals required under each policy. Include variability across repeated seeded runs. |
| 7 | Measure ledger and operational effects under workload, service restarts and conflicting updates. | Report commit latency, time to settlement or release, hold backlog and projection lag. Verify idempotency and reservation invariants under retries. |
| 8 | Consolidate the evaluation, document limitations and add an interactive tracing view if time permits. | Supply scripts, seeds, configurations, metrics and representative traces so a teammate can reproduce the study. Relate claims to observed results and synthetic-data limits. |
