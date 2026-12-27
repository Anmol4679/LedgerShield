# Phase 4A temporal graph experiment

## Dataset and protocol

The default run generated **15,000 offline synthetic INR payments** between pseudonymous accounts from two simulated organizations. Each panel has 260 possible accounts. A scenario definition assigns the ground-truth label before feature extraction. The same motif families occur in both classes, including normal merchant fan-in, payouts, short chains, occasional cycles, and forwarding. Amounts and timing overlap. Transactions can settle after a sampled delay, remain held or awaiting assessments, or be rejected. These are simulated labels and outcomes.

| Chronological panel | Payments | Normal | Suspicious | Settled | Held / rejected / awaiting |
| --- | ---: | ---: | ---: | ---: | ---: |
| Train | 9,000 | 7,074 | 1,926 | 8,216 | 374 / 290 / 120 |
| Validation | 3,000 | 2,334 | 666 | 2,732 | 122 / 102 / 44 |
| Test | 3,000 | 2,369 | 631 | 2,723 | 130 / 105 / 42 |
| Total | 15,000 | 11,777 | 3,223 | 13,671 | 626 / 497 / 206 |

Train and validation use separate streams derived from seed 339. The test panel is independently seeded with 7207. Account IDs and episode instances are disjoint, and each panel begins after the previous panel's latest reservation or settlement, with a two-day gap. The test shares the generator design and broad scenario families. This evaluates a new simulation panel with cold account IDs.

Both forests used training seed 412, 100 trees, minimum leaf size 4, square-root feature sampling, balanced subsample class weights, and the same three candidate depths `8, 14, unlimited`. Preprocessing is fixed feature ordering and float64 input with no fitted transformations. Validation average precision chose the depth. Validation F1 on integer thresholds from 50 to 10,000 in steps of 50 chose the separate research threshold, with ties favoring the higher threshold. The holdout supplied neither decision. [Random Forest documentation](https://scikit-learn.org/stable/modules/generated/sklearn.ensemble.RandomForestClassifier.html)

## Feature definitions

For a candidate at signed time $t$ and reservation position $r$, use settled edges with ledger position strictly less than $r$, a different payment ID, and settlement time in $[t-w,t]$ for the stated window $w$. Ledger position is the pair of integer block number and transaction position. Identical times retain ledger order, including settlements at $t$ that were earlier in the block. Forward-dated edges are excluded from window calculations. Signed timestamps are a local recency proxy. Ledger order determines commit eligibility. Replay starts with an empty graph in each panel and advances settlements up to each candidate's cutoff. Labels, account IDs as numeric or categorical columns, generator identifiers and future review outcomes are absent from the model input. Distinct account IDs support only topology and grouping.

| Feature set A | Computation and relevance |
| --- | --- |
| `amount_paise` | Proposed integer paise. Measures candidate scale. |
| `sender_out_count_24h` | Number of settled sender outflows within 24 hours. Measures activity frequency. |
| `sender_out_volume_paise_24h` | Sum of those outflows. Measures sender throughput. |
| `receiver_in_volume_paise_24h` | Sum of settled receiver inflows within 24 hours. Captures business volume. |
| `sender_mean_out_paise_24h` | Sender outflow volume divided by outflow count, or zero. Captures typical size. |
| `sender_previous_out_gap_seconds` | Seconds since the outflow with the latest ledger position in the window, or 86,400. Measures recency. |
| `sender_amount_to_mean_24h` | Candidate amount divided by mean outflow, or zero. Measures size relative to sender history. |
| `sender_has_outgoing_24h`, `receiver_has_incoming_24h` | Indicators that the respective history exists. Distinguish new and inactive accounts from observed activity. |

| Additions for feature set B | Computation and relevance |
| --- | --- |
| `sender_in_neighbors_10m`, `sender_out_neighbors_10m`, `receiver_in_neighbors_10m`, `receiver_out_neighbors_10m` | Distinct neighboring accounts by direction within ten minutes. Distinguish fan-in and fan-out from repeated payments. |
| `sender_cross_bank_neighbors_24h` | Distinct counterparties connected to the sender through a cross-bank edge within 24 hours. Measures organization-spanning activity. |
| `sender_temporal_two_hop_sources_10m` | Count of distinct sources with a time-ordered two-edge path into the sender, excluding the sender. The first edge must precede the second in ledger order. Measures upstream propagation. |
| `receiver_path_to_sender_10m` | Indicator for a directed path from receiver back to sender in at most three hops, using recent edges. The candidate would close that path. The candidate edge stays hypothetical. |
| `sender_received_to_candidate_ratio_10m` | Total incoming paise in ten minutes divided by candidate paise, capped at 20. Measures relationship to recent funding. |
| `sender_previous_in_gap_seconds` | Seconds since the latest eligible incoming edge in ten minutes, or 600. Captures rapid forwarding. |

The multigraph preserves parallel settlements. Path searches keep up to 12 most recent distinct neighbors per expansion. Counts and volumes use all eligible edges incident on the account in the supplied context. When no history is available, counts, volumes, ratios and graph flags are zero, with the two gap defaults shown above. [NetworkX MultiDiGraph](https://networkx.org/documentation/stable/reference/classes/multidigraph.html)

## Held-out results

The main comparison uses the fixed score of **6,000 out of 10,000**. Average precision and ROC-AUC use continuous scores. Confusion matrices give rows of actual normal and suspicious and columns of predicted normal and suspicious. [Average precision definition](https://scikit-learn.org/stable/modules/generated/sklearn.metrics.average_precision_score.html)

| Metric | A. Transaction only | B. Graph enhanced |
| --- | ---: | ---: |
| Chosen max depth | 8 | 8 |
| Accuracy | 0.7480 | 0.7717 |
| Precision | 0.3360 | 0.4462 |
| Recall | 0.2029 | 0.3550 |
| F1 | 0.2530 | 0.3954 |
| Average precision | 0.3039 | 0.4078 |
| ROC-AUC | 0.6348 | 0.7228 |
| Confusion matrix | `[[2116, 253], [503, 128]]` | `[[2091, 278], [407, 224]]` |
| False positives | 253 | 278 |
| False negatives | 503 | 407 |
| Selected fit time | 0.517 s | 0.419 s |
| Total search fit time | 1.994 s | 1.613 s |
| Train / validation / test feature extraction | 0.541 / 0.097 / 0.099 s | 1.009 / 0.180 / 0.185 s |
| Median / p95 single-row prediction | 4.348 / 5.074 ms | 4.342 / 4.849 ms |

Timing measures this single WSL CPU run. Feature timing includes graph replay, and prediction timing measures 100 single-threaded, already-extracted feature rows. HTTP, history retrieval, and deserialization latency are outside that measurement.

At the fixed policy point, the graph model identified 96 additional suspicious cases and produced 25 additional false positives. The largest training-forest impurity importance was the time since the sender's most recent inflow, followed by receiver 24-hour incoming volume. These are global training-model statistics.

| Validation-selected research threshold | Test precision | Test recall | Test F1 | Test confusion matrix |
| --- | ---: | ---: | ---: | --- |
| A at 4,850 | 0.2706 | 0.6878 | 0.3884 | `[[1199, 1170], [197, 434]]` |
| B at 5,400 | 0.3796 | 0.4723 | 0.4209 | `[[1882, 487], [333, 298]]` |

The research thresholds increase recall with more false positives. Fabric's illustrative threshold remains 6,000. The run measures one simulator configuration and one holdout. The motifs, activity concentrations, settlement delays and historical window assumptions can influence the reported gain. Scores are uncalibrated on synthetic data, and this study does not establish real-world accuracy or novelty.

## Inference contract

`GET /health` retains its existing response. `GET /v1/models` reports bundle availability and metadata. `POST /v1/assessments` requires a bank Bearer credential and an authenticated bank that participates in the supplied candidate. The request contains `payment`, `reservationPosition` and `history`. History accepts the settled-edge records produced by the backend query. The generated `inference-request.json` contains a complete example.

The server limits the body to 4 MiB and the history to 5,000 rows. It reports unavailability with HTTP 503 if a trusted model or valid bank credentials are missing. For context with more than 5,000 rows, a future caller must provide a supported bounded retrieval strategy and document any truncation. Phase 4A authenticates the caller and validates the context structure, organization scope, and temporal cutoff. The caller is trusted to source and authorize the history; the service runs without Fabric or database access.

The score is `floor(clip(p, 0, 1) * 10000 + 0.5)`, where $p$ is the forest's synthetic suspicious-class probability. The response supplies feature values and observed indicators. Its Phase 3-compatible report uses the explanation method `observed-context-v1` and an empty contribution array because observed context is not per-feature attribution. The existing canonical serializer binds the report's payment, cutoff, score and model digest. A hash verifies the content it covers. Model validity and history provenance require separate checks.

The digest pin must be selected from a trusted **locally generated** artifact. Never derive a trust pin from a downloaded or unverified manifest. The server hashes the artifact bytes before deserializing them and checks the feature schema and pinned scikit-learn version. The manifest tracks evaluation, training and dataset configuration alongside the model digest. The model artifact contains the trained estimator and preprocessing contract.

## Reproduce

From the repository root:

~~~bash
ml-service/.venv/bin/python -m pip install --require-hashes --only-binary=:all: -r ml-service/requirements.lock
export PYTHONPATH=ml-service
ml-service/.venv/bin/python -m ledgershield_ml.experiment generate --output .phase4a/payments.csv
ml-service/.venv/bin/python -m ledgershield_ml.experiment train --dataset .phase4a/payments.csv --output .phase4a/run-v2
ml-service/.venv/bin/python -m ledgershield_ml.experiment compare --metrics .phase4a/run-v2/metrics.json
ml-service/.venv/bin/python -m unittest discover -s tests/ml -v
~~~

Use a fresh output directory name for a repeated training run. Generated datasets, bundles, machine-readable metrics and five Vega-Lite SVG figures live under the ignored `.phase4a/` directory. In a separate WSL terminal with port 8000 free:

~~~bash
node scripts/setup-ml-env.mjs
set -a
. ./.env.ml
set +a
export LS_ML_MODEL_DIR="$PWD/.phase4a/run-v2/graph"
export LS_ML_TRUSTED_MODEL_SHA256="$(jq -r '.modelDigest' "$LS_ML_MODEL_DIR/manifest.json")"
ml-service/.venv/bin/python -m uvicorn ledgershield_ml.main:app --app-dir ml-service --host 127.0.0.1 --port 8000
~~~

Then run the inference example from another terminal:

~~~bash
node --env-file=.env.ml scripts/ml-inference-example.mjs .phase4a/run-v2/inference-request.json
~~~

Phase 4B should bind each bank's upstream identity to complete, authorized settled-edge retrieval at the candidate's reservation cutoff. Preserve the exact report and audit the context before sending a score and report hash to Fabric.
