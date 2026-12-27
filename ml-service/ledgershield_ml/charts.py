"""Render publication-ready SVG evaluation figures from local Vega-Lite specs."""

from pathlib import Path

import numpy as np
import vl_convert
from sklearn.metrics import precision_recall_curve, roc_curve

MODELS = ("Transaction only", "Graph enhanced")
COLORS = ("#006D77", "#B44821")


def save(destination: Path, name: str, spec: dict):
    spec = {
        "background": "white", "padding": 12,
        "config": {
            "view": {"stroke": None}, "font": "sans-serif",
            "axis": {"labelFontSize": 12, "titleFontSize": 13, "titlePadding": 9},
            "legend": {"labelFontSize": 12, "title": None, "orient": "bottom"},
            "title": {"fontSize": 15, "anchor": "start", "offset": 12},
        },
        **spec,
    }
    (destination / f"{name}.svg").write_text(vl_convert.vegalite_to_svg(spec), encoding="utf-8")


def color(models=MODELS, colors=COLORS):
    return {"field": "model", "type": "nominal", "scale": {"domain": models, "range": colors}}


def plot_evaluation(destination: Path, labels, results, probabilities, importances):
    names = ("Accuracy", "Precision", "Recall", "F1", "Average precision", "ROC-AUC")
    keys = ("accuracy", "precision", "recall", "f1", "averagePrecision", "rocAuc")
    comparisons = [
        {"model": model, "metric": label, "value": result["operational"][key]}
        for model, result in zip(MODELS, results, strict=True)
        for label, key in zip(names, keys, strict=True)
    ]
    save(destination, "model-comparison", {
        "title": "Random Forest comparison on the synthetic holdout", "width": 650, "height": 280,
        "data": {"values": comparisons},
        "encoding": {
            "x": {"field": "metric", "type": "nominal", "sort": names, "title": None, "axis": {"labelAngle": 0}},
            "xOffset": {"field": "model", "sort": MODELS},
            "y": {"field": "value", "type": "quantitative", "title": "Metric value", "scale": {"domain": [0, 1.12]}},
        },
        "layer": [
            {"mark": "bar", "encoding": {"color": color()}},
            {"mark": {"type": "text", "dy": -9, "fontSize": 11}, "encoding": {"text": {"field": "value", "format": ".2f"}}},
        ],
    })

    matrix_max = max(max(max(row) for row in result["operational"]["confusionMatrix"]) for result in results)
    labels_text = ("Normal", "Suspicious")
    panels = []
    for model, result in zip(MODELS, results, strict=True):
        matrix = result["operational"]["confusionMatrix"]
        rows = [{"actual": label, "predicted": prediction, "count": matrix[i][j]}
                for i, label in enumerate(labels_text) for j, prediction in enumerate(labels_text)]
        panels.append({
            "title": model, "width": 230, "height": 190, "data": {"values": rows},
            "encoding": {
                "x": {"field": "predicted", "type": "nominal", "sort": labels_text, "title": "Predicted"},
                "y": {"field": "actual", "type": "nominal", "sort": labels_text, "title": "Ground truth"},
            },
            "layer": [
                {"mark": "rect", "encoding": {"color": {"field": "count", "type": "quantitative", "legend": None,
                                                       "scale": {"domain": [0, matrix_max], "scheme": "blues"}}}},
                {"mark": {"type": "text", "fontSize": 15}, "encoding": {
                    "text": {"field": "count", "format": ",d"},
                    "color": {"condition": {"test": f"datum.count > {matrix_max / 2}", "value": "white"},
                              "value": "#172B40"},
                }},
            ],
        })
    save(destination, "confusion-matrices", {"title": "Synthetic holdout · threshold 6,000", "hconcat": panels, "spacing": 35})

    for name, curve, x_label, y_label, metric in (
        ("precision-recall", precision_recall_curve, "Recall", "Precision", "averagePrecision"),
        ("roc", roc_curve, "False positive rate", "True positive rate", "rocAuc"),
    ):
        points, legends = [], []
        for model, result, probability in zip(MODELS, results, probabilities, strict=True):
            first, second, _ = curve(labels, probability)
            x, y = (second, first) if name == "precision-recall" else (first, second)
            legend = f"{model} ({result['operational'][metric]:.3f})"
            legends.append(legend)
            points.extend({"model": legend, "x": float(a), "y": float(b), "point": i}
                          for i, (a, b) in enumerate(zip(x, y, strict=True)))
        baseline = float(np.mean(labels)) if name == "precision-recall" else None
        reference = [{"x": 0, "y": baseline or 0}, {"x": 1, "y": baseline or 1}]
        save(destination, name, {
            "title": "Synthetic holdout · " + ("Precision and recall" if baseline else "ROC"),
            "width": 450, "height": 320,
            "encoding": {axis: {"field": axis, "type": "quantitative", "title": title, "scale": {"domain": [0, 1]}}
                         for axis, title in (("x", x_label), ("y", y_label))},
            "layer": [
                {"data": {"values": reference}, "mark": {"type": "line", "color": "#667085", "strokeDash": [6, 4]}},
                {"data": {"values": points}, "mark": {"type": "line", "strokeWidth": 2.4},
                 "encoding": {"color": color(legends), "order": {"field": "point", "type": "quantitative"}}},
            ],
        })

    terms = sorted(importances.items(), key=lambda item: item[1], reverse=True)[:14]
    save(destination, "graph-feature-importance", {
        "title": "Graph-enhanced model · global feature importance", "width": 470, "height": 365,
        "data": {"values": [{"feature": name.replace("_", " "), "value": value} for name, value in terms]},
        "mark": {"type": "bar", "color": COLORS[1]}, "encoding": {
            "x": {"field": "value", "type": "quantitative", "title": "Mean decrease in impurity (training forests)"},
            "y": {"field": "feature", "type": "nominal", "sort": "-x", "title": None, "axis": {"labelLimit": 250}},
        },
    })
