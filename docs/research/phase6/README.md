# LedgerShield Phase 6 research evaluation

This evaluation measures two questions. On the local test network, how do client concurrency and shared accounts affect validated commits and report availability? On a new synthetic panel, how do graph feature categories affect classification and review workload? The live benchmark uses the deployed model. The offline comparison fits separate experimental models in memory.

[Ledger results](artifacts/ledger.json) · [ML results](artifacts/ml.json) · [Threat model and security evidence](threat-model.md) · [IEEE literature matrix](literature.md) · [Teacher demo](teacher-demo.md)

## Ledger benchmark protocol

Run **77f3d78642d** ran on 2026-12-28 UTC from 07:36:19 to 07:42:34. The channel advanced from indexed block 631 to 809. The setup used Fabric 2.5.17, chaincode 1.1.0 sequence 2, PostgreSQL 16.16, Docker 29.10.2, Gateway SDK 1.13.0 and Node.js 22.24.0. All services shared an Intel Core i7-1185G7 WSL2 host with eight logical CPUs and 7.60 GiB of VM memory. The channel configuration showed an etcdraft orderer, a two-second batch timeout and at most ten messages per block. Both banks endorse. The artifact records the base Git commit and harness digest. [Gateway and validation references](literature.md#references)

| Workload | Experimental design |
| --- | --- |
| Disjoint account pairs | At 1, 2, 4 and 8 clients, submit 16 distinct ₹100 payments per level. Each closed-loop lane uses its own fresh sender and receiver, each with ₹10,000 opening balance. Measure reservations, first-bank attestations, and second-bank attestations in consecutive stages. The second attestation settles. Both attestations use a labeled synthetic score and workload marker. |
| Shared sender | Run three waves per client level. Endorse each ₹100 reservation against the same sender version before submitting the wave concurrently. The account has sufficient funds for the entire wave. Read validation codes and balance, settle each wave's winner outside the timing window, and verify that invalid transaction IDs are absent once the projection passes the block. |
| Live ML | Run one simultaneous wave per level. Each fresh ₹100 candidate uses the existing API, indexer, pinned model and ordinary assessment worker. Wait for the authoritative payment decision and two verified reports. Measure the actual report verification endpoint. |

The live client uses a monotonic clock. Commit latency starts at proposal creation and ends at validation status. Stage throughput is the number of valid commits divided by that stage's wall-clock measurement window, excluding setup, warmup, balance checks and cleanup. The disjoint workflow runs with stage barriers. Its stored synthetic lifecycle statistics include those barriers. The ML lifecycle is measured per payment.

A shared SQL observer estimates projection visibility from valid commit acknowledgment to the observed row, at roughly 50 ms polling resolution. A row already indexed at acknowledgment incurs only observer delay. The latency includes observation and query overhead. Live ML lifecycle time starts at the reservation HTTP request and ends when the projection shows a decision and both reports verified. Report verification HTTP includes its SQL and Fabric reads. In-process feature extraction and prediction are elapsed times of CPU-bound work. FastAPI HTTP also includes transfer, parsing, scoring and response handling. The different time intervals and populations should not be summed. P95 uses nearest rank. Small sample sizes make it the observed maximum in several cells.

## Ledger results

Timing triples are **median / mean / p95**. Each disjoint stage has 16 valid samples per level, and the pooled indexer summary has 48.

| Clients | Valid commits | Valid tx/s | Reservation ms | First attestation ms | Settling attestation ms | Indexed visibility ms |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | 48 | 0.486 | 2057.47 / 2059.35 / 2078.09 | 2056.08 / 2056.76 / 2072.02 | 2059.60 / 2059.51 / 2078.25 | 37.21 / 37.33 / 62.30 |
| 2 | 48 | 0.969 | 2061.24 / 2060.89 / 2071.12 | 2055.08 / 2056.88 / 2071.07 | 2067.24 / 2070.68 / 2092.46 | 39.66 / 40.29 / 66.02 |
| 4 | 48 | 1.928 | 2062.85 / 2065.24 / 2082.44 | 2069.70 / 2069.11 / 2074.99 | 2087.63 / 2089.28 / 2114.13 | 38.43 / 44.37 / 85.95 |
| 8 | 48 | 3.765 | 2125.75 / 2125.59 / 2186.51 | 2131.05 / 2132.19 / 2151.41 | 2110.73 / 2110.53 / 2138.20 | 70.86 / 78.43 / 107.44 |

All **192** measured disjoint transactions validated and became visible. No invalid, rejected or unknown statuses occurred in this workload. Throughput rose from **0.486** to **3.765** validated transactions per second. Commit acknowledgment remained around the configured two-second cut interval. The fixed closed-loop workload on one host measures this deployment and workload only. [Throughput figure](artifacts/phase6-throughput.svg) · [Commit and indexer latency figure](artifacts/phase6-ledger-latency.svg)

### Contention and validation

| Clients | Attempts | Valid | Invalid | MVCC | Valid tx/s | Valid commit ms | Invalid commit ms |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | 3 | 3 | 0 | 0 | 0.487 | 2054.99 / 2052.53 / 2056.72 | — |
| 2 | 6 | 3 | 3 | 3 | 0.486 | 2055.46 / 2055.91 / 2058.02 | 2056.35 / 2055.71 / 2057.31 |
| 4 | 12 | 3 | 9 | 9 | 0.477 | 2091.77 / 2092.03 / 2126.02 | 2094.33 / 2093.34 / 2127.54 |
| 8 | 24 | 3 | 21 | 21 | 0.474 | 2096.02 / 2109.29 / 2144.14 | 2095.46 / 2107.55 / 2145.59 |

All **33** invalid transactions were MVCC conflicts and were absent from the projection. All **12** winning reservations settled. The balances conserved the transferred total and no winner's funds remained reserved. The conflict rates describe deliberately synchronized writes to a single account. [Contention figure](artifacts/phase6-contention.svg)

### Pinned model workflow

All 15 payments settled and yielded 30 verified bank reports. This workload used fresh account pairs and equal amounts and produced no ML-triggered holds. The Phase 5 browser evidence separately demonstrates genuine ML-triggered holds and both review outcomes.

| Clients | Verified payments | Complete lifecycle s | Reservation HTTP ms | Verification HTTP ms |
| --- | --- | --- | --- | --- |
| 1 | 1 / 1 | 7.26 / 7.26 / 7.26 | 2217.12 / 2217.12 / 2217.12 | 80.54 / 80.54 / 80.54 |
| 2 | 2 / 2 | 9.29 / 9.29 / 11.43 | 2107.12 / 2107.12 / 2107.41 | 31.54 / 31.54 / 32.53 |
| 4 | 4 / 4 | 13.58 / 13.58 / 20.00 | 2110.12 / 2109.35 / 2111.13 | 30.00 / 31.67 / 42.03 |
| 8 | 8 / 8 | 22.03 / 22.03 / 36.90 | 2119.57 / 2119.58 / 2122.97 | 29.67 / 30.62 / 35.32 |

| Clients | Bank samples | History retrieval ms | FastAPI HTTP ms | Feature extraction ms | Forest prediction ms |
| --- | --- | --- | --- | --- | --- |
| 1 | 2 | 44.46 / 44.46 / 73.58 | 118.79 / 118.79 / 220.64 | 6.67 / 6.67 / 11.63 | 34.75 / 34.75 / 63.85 |
| 2 | 4 | 9.76 / 9.91 / 12.05 | 13.78 / 14.12 / 16.18 | 1.03 / 1.13 / 1.53 | 5.36 / 5.51 / 6.50 |
| 4 | 8 | 10.50 / 10.76 / 14.04 | 13.70 / 15.24 / 24.59 | 1.07 / 1.25 / 1.76 | 5.30 / 5.79 / 7.82 |
| 8 | 16 | 10.59 / 10.94 / 14.37 | 12.01 / 12.61 / 16.82 | 0.97 / 1.07 / 2.27 | 4.86 / 5.32 / 8.76 |

The first wave included the first model requests of this benchmark with no separate ML warmup. Its two samples included one longer inference. The higher-client waves show roughly 5 ms median prediction while complete verification and decision time extends into tens of seconds. This workload includes serial worker processing, validated commits and read visibility. It does not isolate a causal share for each component. [ML latency breakdown figure](artifacts/phase6-ml-latency.svg)

A separate offline microbenchmark isolated the pinned forest's actual process CPU time using 200 precomputed held-out feature rows and 10 warm-up predictions. CPU time was **4.92 / 5.35 / 7.46 ms** median / mean / p95. Wall time for the same calls was **4.92 / 5.35 / 7.47 ms**. This test measures only prediction. Feature extraction, HTTP, ledger validation and queueing use the distinct live measurements above. [Process CPU artifact](artifacts/prediction-cpu.json)

## ML protocol

The Phase 6 dataset consists of 15,000 synthetic payments. Training and validation keep generator seed 339 and the Phase 4A configuration of 260 possible accounts per panel and a suspicious episode rate of 0.13. The new 3,000-payment holdout uses seed **62061**. Phase 4A used seed 7207. Within the experiment the three panels are chronologically ordered and have disjoint accounts and episode instances. Training, validation and holdout contain 1,926, 666 and 591 labeled suspicious payments, respectively. The held-out seed tests a new sample within the same simulator family.

The extractor uses strict ledger order and excludes each candidate and its future activity. Logistic regression fits scaling on training data and selects regularization by validation average precision from C values 0.1, 1 and 10. The chosen C was 10. All forest feature sets use seed 412, 100 trees, depth 8, minimum leaf size four, square-root feature sampling and balanced subsample class weights. This fixed configuration compares each added feature group against the same baseline. Validation F1 chooses a supplemental cutoff with ties favoring the higher score. All choices are fixed before extracting and evaluating held-out features.

The dataset SHA-256 is **01d17ab9bc995898a49434a0eb6c20c42e33232976b578ec7cde5f265581eb2a**. The run used Python 3.14.4, NumPy 2.5.5, pandas 3.1.2, NetworkX 3.7 and scikit-learn 1.10.0, with one forest and BLAS/OpenMP thread. The offline run saved predictions and metrics without serializing a model. A repeat in a fresh directory reproduced both the dataset CSV and the held-out predictions byte for byte. [Original Phase 4A experiment](../../phase4a-research.md)

## ML results

The fixed operating score is **6,000 out of 10,000**. Confusion matrices follow **TN, FP; FN, TP**. Average precision and ROC-AUC use continuous probability rankings.

| Model or feature set | Accuracy | Precision | Recall | F1 | Average precision | ROC-AUC | Confusion matrix |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Logistic regression | 0.6933 | 0.2217 | 0.2217 | 0.2217 | 0.2376 | 0.5962 | [1949, 460; 460, 131] |
| RF transaction only | 0.7537 | 0.3011 | 0.1895 | 0.2326 | 0.2836 | 0.6395 | [2149, 260; 479, 112] |
| RF + neighborhood | 0.7630 | 0.3673 | 0.2809 | 0.3183 | 0.3382 | 0.6687 | [2123, 286; 425, 166] |
| RF + temporal flow | 0.7840 | 0.4368 | 0.3333 | 0.3781 | 0.3539 | 0.7140 | [2155, 254; 394, 197] |
| RF + path and cycle | 0.7650 | 0.3208 | 0.1726 | 0.2244 | 0.2890 | 0.6439 | [2193, 216; 489, 102] |
| RF complete graph | 0.7880 | 0.4524 | 0.3621 | 0.4023 | 0.3772 | 0.7215 | [2150, 259; 377, 214] |

The full graph forest detected **102 more** labeled suspicious payments and produced **one fewer** false positive than the transaction-only forest at 6,000. Its average precision gain was **0.0936**. The paired 500-replicate bootstrap over 1,197 holdout episodes gave a 95% percentile interval of **[0.0579, 0.1295]**, using seed 16031. The interval is conditional on this simulation panel. Accounts shared between episodes can create dependence beyond the bootstrap unit.

Neighborhood counts and recent money-flow features each improved average precision and F1. The path and cycle group slightly improved average precision and lowered false positives while reducing recall and F1 at 6,000. Recent money flow gave the strongest single-group improvement. These groups were added individually to the transaction baseline, so their changes need not add up to the full model's gain. [Comparison](artifacts/phase6-model-comparison.svg) · [Ablation](artifacts/phase6-ablation.svg) · [Precision–recall](artifacts/phase6-precision-recall.svg)

### Validation threshold sensitivity

Workload is the number of flagged candidates in the 3,000-payment validation panel. The actual two-bank policy holds when either assessment reaches the cutoff. Under shared scores, the single-model flagged fraction provides an illustrative workload. Different inference contexts or models can change the joint held fraction.

| Threshold | Precision | Recall | False positives | False negatives | Flagged | Review share |
| --- | --- | --- | --- | --- | --- | --- |
| 4,500 | 0.329 | 0.836 | 1,135 | 109 | 1,692 | 56.4% |
| 5,000 | 0.352 | 0.760 | 930 | 160 | 1,436 | 47.9% |
| 5,400 | 0.438 | 0.572 | 489 | 285 | 870 | 29.0% |
| 5,500 | 0.460 | 0.515 | 402 | 323 | 745 | 24.8% |
| 6,000 | 0.503 | 0.420 | 277 | 386 | 557 | 18.6% |
| 6,500 | 0.499 | 0.350 | 234 | 433 | 467 | 15.6% |
| 7,000 | 0.508 | 0.276 | 178 | 482 | 362 | 12.1% |

The validation-selected 5,400 operating point increased holdout recall from **36.2% to 48.6%** and flagged volume from **473 to 744**, with false positives increasing from 259 to 457. This is a research comparison. The chaincode still uses 6,000. [Validation threshold figure](artifacts/phase6-threshold-sensitivity.svg)

Phase 4A's **35.5%** holdout recall means that 224 of 631 labeled suspicious payments were detected and 407 were missed. Phase 6 still misses 377 of 591. That level of missed activity, synthetic scenario labels and uncalibrated scores limit real-world detection claims. External labels, cost-sensitive validation and institution-specific review workloads would be needed before drawing operational conclusions.

## Security and limitations

The Phase 6 run checked concurrent reservations, invalid transaction exclusion, balance conservation and successful report verification. The [threat model](threat-model.md) distinguishes these observations from prior role, tamper and fault-recovery evidence. The benchmark retained its synthetic records and used the existing network and database. The deployed bundle SHA-256 was **73d78fb1896cd6606cafad2843d47af7a12d78958c16cca073335bf71fe0d57c** before and after the run.

The design uses one local run per client level with fixed order and three contention waves. More repetitions, randomized or interleaved cells and deployment changes would be needed to estimate variability across environments. The 1, 2, 4 and 8 payment ML cells give only coarse tail estimates. The same-host network and shared bank model do not measure independent physical infrastructure or independent model decisions. The offline holdout tests the same synthetic generator family. Both measured runs completed. The pinned scikit-learn version emitted a deprecation warning for logistic regression's C argument and produced valid results.

## Verification record

The production build, two benchmark statistic tests, 18 Python tests, four frontend unit tests, two Express tests and 12 chaincode unit tests passed. Two live read-only Chromium tests verified artifact access and responsive dashboard rendering. The post-run projection matched Fabric through block 809 with zero indexer lag across 340 accounts, 273 payments, 478 assessments and 77 reviews. The ordinary worker reported 82 verified jobs and zero awaiting indexing. These totals include earlier fixtures. Prior live fault evidence is listed separately in the [security matrix](threat-model.md#evidence-matrix).

## Reproduce

Use the [Phase 5 startup guide](../../teacher-demo.md#start-the-services) for existing Fabric, PostgreSQL, Express, FastAPI, indexer and worker processes. Keep the ordinary worker running. Use fresh output paths and run during a quiet period.

~~~bash
mkdir -p .phase6
npm run build --workspace @ledgershield/backend
npm run indexer:status
npm run ml:status
npm run benchmark:ledger -- --output .phase6/ledger-repeat --samples 16 --contention-waves 3 --ml-waves 1
npm run indexer:reconcile
~~~

The ledger output includes raw statuses and timing in **samples.json** and aggregates in **ledger.json**. Setup, warmup and contention-settlement writes are labeled separately. Run model fitting after the ledger benchmark to avoid competing for CPU during measurement.

~~~bash
export PYTHONPATH=ml-service
export OPENBLAS_NUM_THREADS=1 OMP_NUM_THREADS=1 MKL_NUM_THREADS=1
ml-service/.venv/bin/python -m ledgershield_ml.research --output .phase6/ml-repeat
ml-service/.venv/bin/python scripts/benchmarks/prediction_cpu.py \
  --dataset .phase6/ml-repeat/payments.csv --model-dir .phase4a/run-v2/graph \
  --model-sha256 "$(jq -r .modelDigest .phase4a/run-v2/graph/manifest.json)" \
  --output .phase6/ml-repeat/prediction-cpu.json
ml-service/.venv/bin/python -m ledgershield_ml.research_ledger_charts \
  --ledger .phase6/ledger-repeat/ledger.json --output .phase6/ledger-repeat
npm run test:research
ml-service/.venv/bin/python -m unittest discover -s tests/ml -v
~~~

The offline output contains the synthetic CSV and manifest, held-out predictions, **ml.json** and SVG figures. The dashboard reads the reviewed aggregate JSON and matching SVGs in [artifacts](artifacts) independently of service health. Use **npm run test:browser -- research.spec.mjs** for the research panels. [Browser setup](../../development-setup.md#phase-5-dashboard)

### Reproduce prior security evidence

Schedule each write-producing suite separately on the existing network. The Phase 3 reconciliation test needs a stable tip and uses isolated projection schemas for the tamper and restart scenarios. Stop the ordinary assessment worker before Phase 4B, which controls its own recovery worker. Restore the ordinary worker before the browser workflow.

~~~bash
npm run test:fabric
npm run test:phase3
npm run test:phase4b
npm run test:browser -- live.spec.mjs
~~~
