# Roadmap

## Four-week MVP

| Week | Deliverable | Completion criteria |
| --- | --- | --- |
| 1 | Audit the existing Fabric and WSL environment. Scaffold the monorepo and run PostgreSQL 16, Express, FastAPI and the React starter. | Lockfiles install cleanly. Builds and health tests pass. Verify the database from WSL and document startup and pgAdmin. |
| 2 | Implement synthetic accounts, certificate-backed bank roles and reservations in Phase 2A. Upgrade the dedicated channel in Phase 2B for organization-bound assessments, settlement and guarded review. | Verify both peers, legacy preservation, MVCC recovery, committed events and the three live synthetic payment scenarios. |
| 3 | Index valid Fabric blocks into PostgreSQL, expose scoped REST APIs, and add report integrity and settled-edge queries. | Verify backfill, replay, checkpoint recovery, the HTTP payment lifecycle, tamper detection and ledger-order cutoffs. |
| 4 | Add reviewer and regulator views, hold alerts, review actions, tracing and audit lookup. Prepare demo and academic report. | An end-to-end demonstration covers all eight core features, including unauthorized access checks and both final outcomes for held payments. Publish a reproducible synthetic evaluation protocol and record known limitations. |

Phase 4A compares two Random Forests with temporal NetworkX features on synthetic data. Phase 4B adds reservation-time history retrieval, durable assessment jobs, hash-bound reports and two authenticated Fabric attestations. The next milestone is the reviewer and regulator dashboard, followed by wider synthetic evaluation and operational measurement.

## Optional four-week research extension

| Week | Deliverable | Completion criteria |
| --- | --- | --- |
| 5 | Prepare seeded synthetic scenarios with cross-bank patterns and a chronological evaluation split. | Version the generation parameters, labels, graph cutoff, split and baseline feature sets. Test for temporal leakage and data duplication. |
| 6 | Compare transaction-only features with graph-derived features for both models. Study model disagreement and thresholds for the two banks. | Report precision, recall, PR-AUC, false holds and approvals required under each policy. Include variability across repeated seeded runs. |
| 7 | Measure ledger and operational effects under workload, service restarts and conflicting updates. | Report commit latency, time to settlement or release, hold backlog and projection lag. Verify idempotency and reservation invariants under retries. |
| 8 | Consolidate the evaluation, document limitations and add an interactive tracing view if time permits. | Supply scripts, seeds, configurations, metrics and representative traces so a teammate can reproduce the study. Relate claims to observed results and synthetic-data limits. |


## Phase 5 dashboard

The browser workspace presents bank-scoped accounts, payment initiation, ML-backed risk reports, two-bank review, bounded money-flow views, ledger audit, synthetic model analytics and live demo controls. Follow-up research can evaluate calibration and model drift with independent bank data sources and develop a dedicated read-only auditor role.

## Phase 6 evaluation

The [research evaluation](research/phase6/README.md) records a bounded four-level Fabric workload, an independently seeded synthetic holdout, feature ablations, threshold sensitivity, and a threat model tied to new and earlier evidence. The research panels display the measured aggregates alongside the existing dashboard.

## Phase 5B guided demonstration

Use an eight-step default workflow for classroom demonstrations, with the original dashboard available in advanced mode. Recover fixture progress from indexed commits after reauthentication. Demonstrate independent bank reviews, a real rejection, and report hash verification alongside the recorded synthetic evaluation.
