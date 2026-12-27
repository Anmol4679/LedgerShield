"""Reproducible chronological Random Forest comparison on synthetic payment panels."""

import argparse
import hashlib
import json
from importlib.metadata import version
from pathlib import Path
from time import perf_counter

import joblib
import numpy as np
import pandas as pd
from sklearn.ensemble import RandomForestClassifier
from sklearn.metrics import (
    accuracy_score, average_precision_score, confusion_matrix, f1_score, precision_score, recall_score, roc_auc_score,
)

from .charts import plot_evaluation
from .schemas import CandidatePayment, Position, SettledEdge
from .scoring import OPERATIONAL_THRESHOLD, probability_to_scores
from .synthetic import DatasetConfig, SPLITS, save_dataset
from .temporal import BASELINE_SCHEMA, FEATURES_BY_SCHEMA, GRAPH_SCHEMA, FeatureView, TemporalGraph

PAYMENT_FIELDS = ("paymentId", "senderAccountId", "receiverAccountId", "senderMSP", "receiverMSP")
DEPTHS = (8, 14, None)
FOREST_ARGS = {"n_estimators": 100, "min_samples_leaf": 4, "max_features": "sqrt", "class_weight": "balanced_subsample"}


def write_json(path: Path, value):
    path.write_text(json.dumps(value, indent=2, allow_nan=False) + "\n", encoding="utf-8")


def build_cases(rows: pd.DataFrame):
    cases, edges = [], []
    for row in rows.to_dict("records"):
        terms = {field: row[field] for field in PAYMENT_FIELDS}
        terms["amountPaise"] = str(row["amountPaise"])
        payment = CandidatePayment(**terms, currency=row["currency"], createdAt=row["createdAt"],
                                   creationTransactionId=row["creationTransactionId"])
        cutoff = Position(blockNumber=str(row["blockNumber"]), transactionPosition=row["transactionPosition"])
        cases.append((payment, cutoff, row["label"]))
        if row["status"] == "SETTLED":
            edges.append(SettledEdge(**terms, settledAt=row["settledAt"], blockNumber=str(row["settledBlockNumber"]),
                                     transactionPosition=row["settledTransactionPosition"]))
    return sorted(cases, key=lambda case: case[1].order), sorted(edges, key=lambda edge: edge.order)


def extract_panel(cases, settlements):
    history = TemporalGraph()
    edge_index = 0
    features = []
    labels = []
    base_time = extra_time = 0.0
    for payment, cutoff, label in cases:
        start = perf_counter()
        while edge_index < len(settlements) and settlements[edge_index].order < cutoff.order:
            history.add(settlements[edge_index])
            edge_index += 1
        view = FeatureView(history, payment, cutoff)
        baseline = view.baseline()
        middle = perf_counter()
        features.append({**baseline, **view.graph_features()})
        labels.append(label)
        base_time += middle - start
        extra_time += perf_counter() - middle
    return pd.DataFrame(features), np.asarray(labels), {BASELINE_SCHEMA: base_time, GRAPH_SCHEMA: base_time + extra_time}


def validate_panels(frame):
    if set(frame["split"]) != set(SPLITS) or not frame["paymentId"].is_unique:
        raise ValueError("Expected exactly three panels with unique payment IDs")
    accounts_seen, groups_seen = set(), set()
    last_position, last_date = (-1, -1), ""
    for split in SPLITS:
        rows = frame[frame["split"] == split]
        accounts = set(rows["senderAccountId"]) | set(rows["receiverAccountId"])
        groups = set(rows["episode"])
        if accounts_seen & accounts or groups_seen & groups:
            raise ValueError("Accounts or episodes overlap between partitions")
        accounts_seen.update(accounts)
        groups_seen.update(groups)
        if set(rows["label"]) != {0, 1}:
            raise ValueError(f"Both classes must occur in the {split} panel")
        positions = list(zip(rows["blockNumber"], rows["transactionPosition"], strict=True))
        settled = rows[rows["status"] == "SETTLED"]
        settled_positions = list(zip(settled["settledBlockNumber"], settled["settledTransactionPosition"], strict=True))
        first, last = min(positions), max(positions + settled_positions)
        if first <= last_position or rows["createdAt"].min() <= last_date:
            raise ValueError("Panels must be chronologically disjoint")
        if len(set(positions + settled_positions)) != len(positions + settled_positions):
            raise ValueError("Ledger positions cannot repeat")
        for row in settled.itertuples():
            if (row.settledBlockNumber, row.settledTransactionPosition) <= (row.blockNumber, row.transactionPosition):
                raise ValueError("A settlement must follow its own reservation")
        last_position = last
        last_date = max(rows["createdAt"].max(), settled["settledAt"].max()) if len(settled) else rows["createdAt"].max()


def metrics(labels, probabilities, threshold):
    classified = probability_to_scores(probabilities) >= threshold
    matrix = confusion_matrix(labels, classified, labels=[0, 1])
    return {
        "threshold": threshold,
        "accuracy": accuracy_score(labels, classified),
        "precision": precision_score(labels, classified, zero_division=0),
        "recall": recall_score(labels, classified, zero_division=0),
        "f1": f1_score(labels, classified, zero_division=0),
        "averagePrecision": average_precision_score(labels, probabilities),
        "rocAuc": roc_auc_score(labels, probabilities),
        "confusionMatrix": matrix.tolist(),
        "falsePositives": int(matrix[0, 1]),
        "falseNegatives": int(matrix[1, 0]),
    }


def inference_latency(model, test):
    model.predict_proba(test[:1])
    durations = []
    for row in test[:100]:
        started = perf_counter()
        model.predict_proba(row.reshape(1, -1))
        durations.append((perf_counter() - started) * 1000)
    return {"samples": len(durations), "medianMs": float(np.median(durations)),
            "p95Ms": float(np.percentile(durations, 95))}


def train_model(panels, schema, seed):
    ordering = FEATURES_BY_SCHEMA[schema]
    matrices = [panels[name][0].loc[:, list(ordering)].to_numpy(dtype=np.float64) for name in SPLITS]
    train, validation, test = matrices
    train_y, validation_y, test_y = [panels[name][1] for name in SPLITS]
    runs = []
    best = None
    for depth in DEPTHS:
        model = RandomForestClassifier(**FOREST_ARGS, random_state=seed, n_jobs=2, max_depth=depth)
        started = perf_counter()
        model.fit(train, train_y)
        duration = perf_counter() - started
        model.n_jobs = 1
        probabilities = model.predict_proba(validation)[:, 1]
        ap = float(average_precision_score(validation_y, probabilities))
        runs.append({"maxDepth": depth, "validationAveragePrecision": ap, "fitSeconds": duration})
        if best is None or ap > best[0]:
            best = (ap, model, probabilities, duration)
    _, model, validation_probabilities, duration = best
    val_scores = probability_to_scores(validation_probabilities)
    research_threshold = max(range(50, 10_001, 50), key=lambda cutoff: (
        f1_score(validation_y, val_scores >= cutoff, zero_division=0), cutoff,
    ))
    probabilities = model.predict_proba(test)[:, 1]
    result = {
        "schema": schema, "featureOrder": list(ordering), "search": runs, "selectedMaxDepth": model.max_depth,
        "trainingSeconds": duration, "searchFitSeconds": sum(entry["fitSeconds"] for entry in runs),
        "featureExtractionSeconds": {split: panels[split][2][schema] for split in SPLITS},
        "inference": inference_latency(model, test),
        "operational": metrics(test_y, probabilities, OPERATIONAL_THRESHOLD),
        "researchThreshold": {"validation": metrics(validation_y, validation_probabilities, research_threshold),
                              "test": metrics(test_y, probabilities, research_threshold)},
    }
    return model, result, probabilities


def save_bundle(directory, model, result, dataset, training_seed):
    directory.mkdir(parents=True)
    path = directory / "model.joblib"
    joblib.dump({"model": model, "preprocessing": "identity-float64-v1", "featureOrder": result["featureOrder"],
                 "featureSchemaVersion": result["schema"]}, path, compress=3)
    digest = hashlib.sha256(path.read_bytes()).hexdigest()
    write_json(directory / "manifest.json", {
        "bundleVersion": 1, "modelVersion": f"ls-rf-{result['schema']}-{digest[:12]}",
        "modelDigest": digest, "featureSchemaVersion": result["schema"], "featureOrder": result["featureOrder"],
        "preprocessing": "identity-float64-v1", "dataset": dataset, "trainingSeed": training_seed,
        "dependencies": {name: version(name) for name in ("numpy", "pandas", "scikit-learn", "joblib", "networkx")},
        "evaluation": result,
    })


def run_experiment(dataset_path: Path, output: Path, seed: int):
    manifest = json.loads(dataset_path.with_suffix(".manifest.json").read_text(encoding="utf-8"))
    if manifest["datasetSha256"] != hashlib.sha256(dataset_path.read_bytes()).hexdigest():
        raise ValueError("Dataset does not match its generation manifest")
    frame = pd.read_csv(dataset_path, dtype={"settledBlockNumber": "Int64", "settledTransactionPosition": "Int64"})
    validate_panels(frame)
    output.mkdir(parents=True, exist_ok=False)
    panels = {}
    data_counts = {}
    for split in SPLITS:
        rows = frame[frame["split"] == split]
        cases, edges = build_cases(rows)
        panels[split] = extract_panel(cases, edges)
        data_counts[split] = {
            "rows": len(rows), "suspicious": int(rows["label"].sum()), "normal": int((rows["label"] == 0).sum()),
            "statuses": {key: int(value) for key, value in rows["status"].value_counts().items()},
        }
        if split == "test":
            candidate, cutoff, _ = cases[min(199, len(cases) - 1)]
            write_json(output / "inference-request.json", {
                "payment": candidate.model_dump(), "reservationPosition": cutoff.model_dump(),
                "history": [edge.model_dump() for edge in edges if edge.order < cutoff.order],
            })
    results, probabilities = [], []
    for name, schema in (("transaction", BASELINE_SCHEMA), ("graph", GRAPH_SCHEMA)):
        model, result, scores = train_model(panels, schema, seed)
        save_bundle(output / name, model, result, manifest, seed)
        results.append(result)
        probabilities.append(scores)
    importances = dict(zip(FEATURES_BY_SCHEMA[GRAPH_SCHEMA], model.feature_importances_.tolist(), strict=True))
    write_json(output / "metrics.json", {"dataset": manifest, "panels": data_counts, "trainingSeed": seed,
                "forestParameters": FOREST_ARGS, "models": results, "graphImpurityImportance": importances})
    plot_evaluation(output, panels["test"][1], results, probabilities, importances)
    return output / "metrics.json"


def compare(path: Path):
    summary = json.loads(path.read_text(encoding="utf-8"))
    for result in summary["models"]:
        operational = result["operational"]
        print(f"{result['schema']}  AP={operational['averagePrecision']:.4f}  ROC-AUC={operational['rocAuc']:.4f}  "
              f"precision={operational['precision']:.4f}  recall={operational['recall']:.4f}  F1={operational['f1']:.4f}")
    print(path)


def main():
    parser = argparse.ArgumentParser(prog="python -m ledgershield_ml.experiment")
    commands = parser.add_subparsers(dest="command", required=True)
    generate = commands.add_parser("generate")
    generate.add_argument("--output", type=Path, required=True)
    generate.add_argument("--count", type=int, default=15_000)
    generate.add_argument("--accounts-per-panel", type=int, default=260)
    generate.add_argument("--seed", type=int, default=339)
    generate.add_argument("--test-seed", type=int, default=7207)
    generate.add_argument("--suspicious-episode-rate", type=float, default=0.13)
    train = commands.add_parser("train")
    train.add_argument("--dataset", type=Path, required=True)
    train.add_argument("--output", type=Path, required=True)
    train.add_argument("--seed", type=int, default=412)
    compare_parser = commands.add_parser("compare")
    compare_parser.add_argument("--metrics", type=Path, required=True)
    args = parser.parse_args()
    if args.command == "generate":
        data = save_dataset(DatasetConfig(args.count, args.accounts_per_panel, args.seed,
                                         args.test_seed, args.suspicious_episode_rate), args.output)
        print(data.groupby("split")["label"].agg(["size", "sum"]).rename(columns={"size": "payments", "sum": "suspicious"}))
        print(args.output)
    elif args.command == "train":
        compare(run_experiment(args.dataset, args.output, args.seed))
    else:
        compare(args.metrics)


if __name__ == "__main__":
    main()
