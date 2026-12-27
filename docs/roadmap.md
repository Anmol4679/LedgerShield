# Roadmap

## Four-week MVP

| Week | Deliverable | Completion criteria |
| --- | --- | --- |
| 1 | Audit the existing Fabric and WSL environment. Scaffold the monorepo and run PostgreSQL 16, Express, FastAPI and the React starter. | Lockfiles install cleanly. Builds and health tests pass. Verify the database from WSL and document startup and pgAdmin. |
| 2 | Implement synthetic accounts, certificate-backed bank roles and reservations in Phase 2A. Upgrade the dedicated channel in Phase 2B for organization-bound assessments, settlement and guarded review. | Verify both peers, legacy preservation, MVCC recovery, committed events and the three live synthetic payment scenarios. |
| 3 | Project validated Fabric events into PostgreSQL, build a temporal NetworkX graph and generate synthetic scenarios. Train Logistic Regression and Random Forest baselines. Connect each bank's off-chain assessor to its enrolled Fabric identity. | Verify projection replay without duplicates and bind each versioned report to the on-chain payment digest and creation transaction. Produce repeatable graph features and cross-bank traces. |
| 4 | Add reviewer and regulator views, hold alerts, review actions, tracing and audit lookup. Prepare demo and academic report. | An end-to-end demonstration covers all eight core features, including unauthorized access checks and both final outcomes for held payments. Publish a reproducible synthetic evaluation protocol and record known limitations. |

## Optional four-week research extension

| Week | Deliverable | Completion criteria |
| --- | --- | --- |
| 5 | Prepare seeded synthetic scenarios with cross-bank patterns and a chronological evaluation split. | Version the generation parameters, labels, graph cutoff, split and baseline feature sets. Test for temporal leakage and data duplication. |
| 6 | Compare transaction-only features with graph-derived features for both models. Study model disagreement and thresholds for the two banks. | Report precision, recall, PR-AUC, false holds and approvals required under each policy. Include variability across repeated seeded runs. |
| 7 | Measure ledger and operational effects under workload, service restarts and conflicting updates. | Report commit latency, time to settlement or release, hold backlog and projection lag. Verify idempotency and reservation invariants under retries. |
| 8 | Consolidate the evaluation, document limitations and add an interactive tracing view if time permits. | Supply scripts, seeds, configurations, metrics and representative traces so a teammate can reproduce the study. Relate claims to observed results and synthetic-data limits. |
