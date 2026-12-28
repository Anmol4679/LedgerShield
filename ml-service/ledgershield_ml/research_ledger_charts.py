"""Render Phase 6 ledger figures from a completed JSON measurement artifact."""

import argparse
import json
from pathlib import Path

from .charts import save

STAGES = ("reservation", "attestation", "settlement")
STAGE_LABELS = ("Reservation", "First attestation", "Settling attestation")
COLORS = ("#006D77", "#4B50A7", "#B44821")
CLIENTS = {"field": "clients", "type": "ordinal", "title": "Concurrent clients", "sort": [1, 2, 4, 8]}


def by_stage(metric, title, values, field="stage"):
    return {
        "title": title, "width": 410, "height": 220, "data": {"values": values},
        "mark": {"type": "bar", "cornerRadiusEnd": 2},
        "encoding": {
            "x": CLIENTS, "xOffset": {"field": field, "sort": STAGE_LABELS} if field == "stage" else {"field": field},
            "y": {"field": "value", "type": "quantitative", "title": metric},
            "color": {"field": field, "type": "nominal", "scale": {"range": COLORS}},
        },
    }


def render(ledger, output):
    if ledger.get("schemaVersion") != 1 or not ledger.get("complete"):
        raise ValueError("Use a complete, version 1 ledger benchmark artifact")
    load = ledger["synthetic"]
    points = [(cell["concurrency"], label, cell["stages"][stage]) for cell in load
              for stage, label in zip(STAGES, STAGE_LABELS, strict=True)]
    save(output, "phase6-throughput", by_stage("Valid transactions / second", "Fabric fixed workload · validated throughput",
         [{"clients": clients, "stage": label, "value": stage["validTps"]} for clients, label, stage in points]))
    graphs = []
    for metric, label in (("validLatency", "Commit acknowledgment"), ("indexDelay", "Visibility after acknowledgment")):
        values = [{"clients": clients, "stage": stage_name, "value": stage[metric]["p95Ms"]}
                  for clients, stage_name, stage in points if stage[metric]["p95Ms"] is not None]
        graphs.append(by_stage("p95 milliseconds", label, values))
    save(output, "phase6-ledger-latency", {
        "title": "Fabric validation and projection visibility · separate scales",
        "hconcat": graphs, "resolve": {"scale": {"y": "independent"}},
    })
    conflict = [{"clients": cell["concurrency"], "status": label, "count": cell[key]}
                for cell in ledger["contention"]
                for label, key in (("Valid", "valid"), ("MVCC conflict", "mvcc"), ("Unknown", "unknown"))]
    save(output, "phase6-contention", {
        "title": "Shared sender · pre-endorsed concurrency trials", "width": 380, "height": 220,
        "data": {"values": conflict}, "mark": {"type": "bar"},
        "encoding": {"x": CLIENTS, "y": {"field": "count", "type": "quantitative", "title": "Transactions"},
                     "color": {"field": "status", "type": "nominal", "scale": {"range": ("#B44821","#6F7A8C","#006D77")}}},
    })
    outcome = by_stage("Median milliseconds", "Complete lifecycle and HTTP requests",
        [{"clients": cell["concurrency"], "series": label, "value": cell[key]["medianMs"]}
         for cell in ledger["ml"] for key, label in (("lifecycle","Complete verified"), ("reservationHttp","Reservation HTTP"),
                                                      ("verificationHttp","Verification HTTP"))], "series")
    components = by_stage("Median milliseconds", "FastAPI and in-process stages",
        [{"clients": cell["concurrency"], "series": label, "value": cell[key]["medianMs"]}
         for cell in ledger["ml"] for key, label in (("inferenceHttpMs","Inference HTTP"),
                                                      ("featureMs","Feature extraction"), ("predictionMs","Forest prediction"))], "series")
    save(output, "phase6-ml-latency", {
        "title": "Pinned ML workflow · stage timings with separate scales",
        "hconcat": [outcome, components], "resolve": {"scale": {"color": "independent", "y":"independent"}},
    })


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--ledger", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    render(json.loads(args.ledger.read_text()), args.output)


if __name__ == "__main__":
    main()
