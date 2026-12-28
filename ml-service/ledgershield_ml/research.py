"""Phase 6 evaluation. Train isolated experimental models in memory only."""

import argparse
import json
import platform
from dataclasses import asdict
from importlib.metadata import version
from pathlib import Path
from time import perf_counter

import numpy as np
from sklearn.ensemble import RandomForestClassifier
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import average_precision_score, f1_score, precision_recall_curve
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler

from .experiment import FOREST_ARGS, build_cases, extract_panel, metrics, validate_panels, write_json
from .scoring import OPERATIONAL_THRESHOLD, probability_to_scores
from .synthetic import DatasetConfig, SPLITS, save_dataset
from .temporal import BASELINE_FEATURES, GRAPH_FEATURES
from .charts import save

TRAIN_SEED = 412
TEST_SEED = 62061
BOOTSTRAP_SEED = 16031
BOOTSTRAP_REPEATS = 500
DEPTH = 8
LR_CANDIDATES = (0.1, 1.0, 10.0)
THRESHOLDS = sorted({*range(2500, 9001, 250), OPERATIONAL_THRESHOLD})
NEIGHBORHOOD = (
    "sender_in_neighbors_10m", "sender_out_neighbors_10m", "receiver_in_neighbors_10m",
    "receiver_out_neighbors_10m", "sender_cross_bank_neighbors_24h",
)
TEMPORAL_FLOW = ("sender_received_to_candidate_ratio_10m", "sender_previous_in_gap_seconds")
PATH_AND_CYCLE = ("sender_temporal_two_hop_sources_10m", "receiver_path_to_sender_10m")
FEATURES = {
    "transaction": BASELINE_FEATURES,
    "neighborhood": BASELINE_FEATURES + NEIGHBORHOOD,
    "temporalFlow": BASELINE_FEATURES + TEMPORAL_FLOW,
    "pathCycle": BASELINE_FEATURES + PATH_AND_CYCLE,
    "fullGraph": GRAPH_FEATURES,
}
FORESTS = {
    "rf-transaction": ("RF transaction only", "transaction"),
    "rf-neighborhood": ("RF + neighborhood", "neighborhood"),
    "rf-temporal-flow": ("RF + temporal flow", "temporalFlow"),
    "rf-path-cycle": ("RF + path and cycle", "pathCycle"),
    "rf-graph": ("RF complete graph", "fullGraph"),
}
MAIN_MODELS = ("lr-transaction", "rf-transaction", "rf-graph")
PALETTE = ("#884510", "#006D77", "#4B50A7")
METRICS = {
    "Accuracy": "accuracy", "Precision": "precision", "Recall": "recall",
    "F1": "f1", "Average precision": "averagePrecision", "ROC-AUC": "rocAuc",
}


def panel_features(frame, split):
    rows = frame[frame["split"] == split]
    cases, edges = build_cases(rows)
    columns, labels, elapsed = extract_panel(cases, edges)
    ordered = rows.sort_values(["blockNumber", "transactionPosition"])
    return columns, labels, elapsed, ordered


def matrix(frame, category):
    return frame.loc[:, list(FEATURES[category])].to_numpy(dtype=np.float64)


def validation_threshold(labels, probability):
    scores = probability_to_scores(probability)
    return max(range(50, 10001, 50), key=lambda cutoff: (
        f1_score(labels, scores >= cutoff, zero_division=0), cutoff,
    ))


def select_models(train, validation, train_labels, val_labels):
    tx_train, tx_val = matrix(train, "transaction"), matrix(validation, "transaction")
    candidates = []
    for c in LR_CANDIDATES:
        started = perf_counter()
        model = make_pipeline(StandardScaler(), LogisticRegression(C=c, class_weight="balanced", max_iter=1000))
        model.fit(tx_train, train_labels)
        elapsed = perf_counter() - started
        ap = float(average_precision_score(val_labels, model.predict_proba(tx_val)[:, 1]))
        candidates.append((c, model, ap, elapsed))
    c, lr, _, elapsed = max(candidates, key=lambda candidate: candidate[2])
    models = {"lr-transaction": ("Logistic regression", "transaction", lr, {"C": c, "fitSeconds": elapsed})}
    for key, (label, category) in FORESTS.items():
        model = RandomForestClassifier(**FOREST_ARGS, max_depth=DEPTH, random_state=TRAIN_SEED, n_jobs=1)
        started = perf_counter()
        model.fit(matrix(train, category), train_labels)
        models[key] = (label, category, model, {"fitSeconds": perf_counter() - started})
    return models, [{"C": c, "validationAveragePrecision": ap, "fitSeconds": time}
                    for c, _, ap, time in candidates]


def workload(labels, probability, cutoff):
    result = metrics(labels, probability, cutoff)
    flagged = sum(row[1] for row in result["confusionMatrix"])
    return {**result, "flagged": flagged, "reviewShare": flagged / len(labels)}


def paired_episode_bootstrap(labels, episodes, baseline, graph):
    groups = {}
    for i, episode in enumerate(episodes):
        groups.setdefault(episode, []).append(i)
    indices = list(groups.values())
    rng = np.random.default_rng(BOOTSTRAP_SEED)
    deltas = []
    for _ in range(BOOTSTRAP_REPEATS):
        sampled = rng.integers(0, len(indices), size=len(indices))
        picked = np.concatenate([indices[i] for i in sampled])
        y = labels[picked]
        if np.unique(y).size == 2:
            deltas.append(average_precision_score(y, graph[picked]) - average_precision_score(y, baseline[picked]))
    low, high = np.percentile(deltas, [2.5, 97.5])
    return {
        "resamplingUnit": "scenario episode", "episodes": len(groups), "seed": BOOTSTRAP_SEED,
        "replicates": len(deltas), "lower95": float(low), "upper95": float(high),
        "observedDelta": float(average_precision_score(labels, graph) - average_precision_score(labels, baseline)),
    }


def color(field, order, colors=PALETTE):
    return {"field": field, "type": "nominal", "scale": {"domain": order, "range": colors}}


def plot_models(output, model_rows, probabilities, labels):
    labels_by_key = {key: model_rows[key]["label"] for key in MAIN_MODELS}
    order = list(labels_by_key.values())
    rows = [{"model": model_rows[key]["label"], "metric": name, "value": model_rows[key]["test"][metric]}
            for name, metric in METRICS.items() for key in MAIN_MODELS]
    save(output, "phase6-model-comparison", {
        "title": "Phase 6 synthetic holdout · operational threshold 6,000", "width": 560, "height": 235,
        "data": {"values": rows}, "mark": {"type": "bar", "cornerRadiusEnd": 2},
        "encoding": {
            "x": {"field": "metric", "type": "nominal", "sort": list(METRICS), "title": None, "axis": {"labelAngle": 0}},
            "xOffset": {"field": "model", "sort": order},
            "y": {"field": "value", "type": "quantitative", "title": "Metric value", "scale": {"domain": [0, 1]}},
            "color": color("model", order),
        },
    })
    rows = [{"variant": model_rows[k]["label"], "ap": model_rows[k]["test"]["averagePrecision"],
             "f1": model_rows[k]["test"]["f1"]} for k in FORESTS]
    save(output, "phase6-ablation", {
        "title": "Fixed Random Forest · graph feature ablation", "width": 360, "height": 220,
        "data": {"values": rows}, "transform": [{"fold": ["ap", "f1"], "as": ["metric", "value"]}],
        "mark": {"type": "bar", "cornerRadiusEnd": 2},
        "encoding": {
            "y": {"field": "variant", "type": "nominal", "sort": [v["variant"] for v in rows], "title": None},
            "yOffset": {"field": "metric"},
            "x": {"field": "value", "type": "quantitative", "title": "Holdout metric"},
            "color": color("metric", ["ap", "f1"], ("#006D77", "#4B50A7")),
        },
    })
    points = []
    for key in MAIN_MODELS:
        precision, recall, _ = precision_recall_curve(labels, probabilities[key])
        points.extend({"model": labels_by_key[key], "recall": float(r), "precision": float(p), "step": i}
                      for i, (p, r) in enumerate(zip(precision, recall, strict=True)))
    save(output, "phase6-precision-recall", {
        "title": "Phase 6 independent synthetic holdout · precision and recall", "width": 460, "height": 265,
        "layer": [
            {"data": {"values": [{"prevalence": float(np.mean(labels))}]},
             "mark": {"type": "rule", "strokeDash": [4, 4], "color": "#596579"},
             "encoding": {"y": {"field": "prevalence", "type": "quantitative", "scale": {"domain": [0, 1]}}}},
            {"data": {"values": points}, "mark": {"type": "line", "strokeWidth": 2},
             "encoding": {
                 "x": {"field": "recall", "type": "quantitative", "title": "Recall", "scale": {"domain": [0, 1]}},
                 "y": {"field": "precision", "type": "quantitative", "title": "Precision", "scale": {"domain": [0, 1]}},
                 "order": {"field": "step", "type": "quantitative"}, "color": color("model", order),
             }},
        ],
    })


def plot_thresholds(output, rows):
    def panel(series, title, fixed=False):
        x_axis = {"field": "threshold", "type": "quantitative", "title": "Risk score cutoff / 10,000",
                  "scale": {"domain": [2500, 9000]}}
        return {"width": 345, "height": 218, "title": title, "layer": [
            {"data": {"values": [{"threshold": OPERATIONAL_THRESHOLD}]},
             "mark": {"type": "rule", "strokeDash": [5, 4], "color": "#111827"}, "encoding": {"x": x_axis}},
            {"data": {"values": rows}, "transform": [{"fold": series, "as": ["metric", "value"]}],
             "mark": {"type": "line", "point": {"size": 20}},
             "encoding": {"x": x_axis, "y": {"field": "value", "type": "quantitative", "title": title,
                                            **({"scale": {"domain": [0, 1]}} if fixed else {})},
                          "color": color("metric", series, PALETTE[:len(series)])}},
        ]}
    save(output, "phase6-threshold-sensitivity", {
        "title": "Graph forest validation · dashed rule at operational 6,000",
        "hconcat": [panel(["precision", "recall", "reviewShare"], "Rate", True),
                    panel(["falsePositives", "falseNegatives"], "Validation payments")],
        "resolve": {"scale": {"color": "independent"}},
    })


def run(output):
    output.mkdir(parents=True, exist_ok=False)
    config = DatasetConfig(test_seed=TEST_SEED)
    frame = save_dataset(config, output / "payments.csv")
    validate_panels(frame)
    train, train_labels, train_time, _ = panel_features(frame, "train")
    val, val_labels, val_time, _ = panel_features(frame, "validation")
    models, search = select_models(train, val, train_labels, val_labels)
    val_probabilities = {key: model.predict_proba(matrix(val, category))[:, 1]
                         for key, (_, category, model, _) in models.items()}
    cutoffs = {key: validation_threshold(val_labels, values) for key, values in val_probabilities.items()}
    sensitivity = {key: [workload(val_labels, val_probabilities[key], cutoff) for cutoff in THRESHOLDS]
                   for key in MAIN_MODELS}
    # Freeze model choices and thresholds before extracting held-out features and scoring.
    test, test_labels, test_time, ordered = panel_features(frame, "test")
    probabilities = {key: model.predict_proba(matrix(test, category))[:, 1]
                     for key, (_, category, model, _) in models.items()}
    results = {key: {"label": label, "featureGroup": category, **details,
                     "validation": workload(val_labels, val_probabilities[key], OPERATIONAL_THRESHOLD),
                     "test": workload(test_labels, probabilities[key], OPERATIONAL_THRESHOLD),
                     "researchThreshold": {"cutoff": cutoffs[key],
                                           "validation": workload(val_labels, val_probabilities[key], cutoffs[key]),
                                           "test": workload(test_labels, probabilities[key], cutoffs[key])}}
               for key, (label, category, _, details) in models.items()}
    manifest = json.loads((output / "payments.manifest.json").read_text())
    report = {
        "schemaVersion": 1, "dataset": manifest, "datasetConfig": asdict(config), "trainingSeed": TRAIN_SEED,
        "forest": {**FOREST_ARGS, "max_depth": DEPTH, "n_jobs": 1}, "logisticSearch": search,
        "operationalThreshold": OPERATIONAL_THRESHOLD, "featureGroups": FEATURES,
        "panels": {name: {"rows": len(rows), "suspicious": int(rows.label.sum()), "episodes": rows.episode.nunique()}
                   for name in SPLITS if len(rows := frame[frame.split == name])},
        "environment": {"python": platform.python_version(), "kernel": platform.release(),
                        "dependencies": {key: version(key) for key in ("numpy", "pandas", "scikit-learn", "networkx", "vl-convert-python")}},
        "featureExtractionSeconds": {"train": train_time, "validation": val_time, "test": test_time},
        "models": results, "validationThresholds": sensitivity,
        "pairedTestApDelta": paired_episode_bootstrap(test_labels, ordered.episode.to_numpy(),
                                                      probabilities["rf-transaction"], probabilities["rf-graph"]),
    }
    write_json(output / "ml.json", report)
    (ordered[["paymentId", "episode", "label"]]
     .assign(**{key: score for key, score in probabilities.items()})
     .to_csv(output / "heldout-scores.csv", index=False))
    plot_models(output, results, probabilities, test_labels)
    plot_thresholds(output, sensitivity["rf-graph"])
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, required=True)
    arguments = parser.parse_args()
    report = run(arguments.output)
    for model in report["models"].values():
        test = model["test"]
        print(f"{model['label']}: AP {test['averagePrecision']:.4f}, F1 {test['f1']:.4f}, recall {test['recall']:.4f}")


if __name__ == "__main__":
    main()
