"""Measure process CPU and elapsed time for the pinned forest on precomputed rows."""

import argparse
import hashlib
import json
from importlib.metadata import version
from pathlib import Path
from time import perf_counter_ns, process_time_ns

import numpy as np
import pandas as pd

from ledgershield_ml.inference import load_bundle
from ledgershield_ml.research import panel_features

WARMUP = 10
SAMPLES = 200


def summarize(values):
    return {
        "n": len(values),
        "medianMs": float(np.median(values)),
        "meanMs": float(np.mean(values)),
        "p95Ms": float(np.percentile(values, 95, method="inverted_cdf")),
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dataset", required=True, type=Path)
    parser.add_argument("--model-dir", required=True, type=Path)
    parser.add_argument("--model-sha256", required=True)
    parser.add_argument("--output", required=True, type=Path)
    args = parser.parse_args()
    model = load_bundle(args.model_dir, args.model_sha256)
    frame = pd.read_csv(args.dataset, dtype={"settledBlockNumber": "Int64", "settledTransactionPosition": "Int64"})
    values, _, _, _ = panel_features(frame, "test")
    matrix = values.loc[:, list(model.feature_order)].to_numpy(dtype=np.float64)
    if len(matrix) < WARMUP + SAMPLES:
        raise ValueError("The test panel does not have enough rows")
    for row in matrix[:WARMUP]:
        model.estimator.predict_proba(row.reshape(1, -1))
    wall_ms, cpu_ms = [], []
    for row in matrix[WARMUP:WARMUP + SAMPLES]:
        values = row.reshape(1, -1)
        began_wall = perf_counter_ns()
        began_cpu = process_time_ns()
        model.estimator.predict_proba(values)
        cpu_ms.append((process_time_ns() - began_cpu) / 1_000_000)
        wall_ms.append((perf_counter_ns() - began_wall) / 1_000_000)
    result = {
        "schemaVersion": 1, "modelVersion": model.version, "modelDigest": model.digest,
        "datasetSha256": hashlib.sha256(args.dataset.read_bytes()).hexdigest(),
        "method": "predictions on the first 200 held-out rows after 10 warm-up rows, with precomputed features",
        "scikitLearnVersion": version("scikit-learn"), "forestJobs": model.estimator.n_jobs,
        "processCpu": summarize(cpu_ms), "wallClock": summarize(wall_ms),
    }
    with args.output.open("x", encoding="utf-8") as output:
        json.dump(result, output, indent=2, allow_nan=False)
        output.write("\n")
    print(json.dumps(result["processCpu"]))


if __name__ == "__main__":
    main()
