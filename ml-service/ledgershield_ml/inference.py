"""Load a locally trusted Random Forest bundle and score bounded historical context."""

import hashlib
import io
import json
from dataclasses import dataclass
from hmac import compare_digest
from importlib.metadata import version
from pathlib import Path
from time import perf_counter

import joblib
import numpy as np
from sklearn.ensemble import RandomForestClassifier

from .report_integrity import HEX, report_digest, text_pattern
from .schemas import AssessmentRequest, Organization
from .scoring import probability_to_scores
from .temporal import FEATURES_BY_SCHEMA, FeatureView, TemporalGraph


@dataclass(frozen=True)
class LocalModel:
    estimator: RandomForestClassifier
    feature_order: tuple[str, ...]
    version: str
    digest: str
    schema: str

    def metadata(self):
        return {"available": True, "modelVersion": self.version, "modelDigest": self.digest,
                "featureSchemaVersion": self.schema, "featureOrder": self.feature_order,
                "scoreRange": [0, 10000], "trainingDomain": "synthetic"}

    def assess(self, request: AssessmentRequest, assessor: Organization):
        payment, cutoff = request.payment, request.reservationPosition
        started = perf_counter()
        graph = TemporalGraph.from_history(request.history, cutoff, payment.paymentId)
        features = FeatureView(graph, payment, cutoff).features(self.schema)
        row = np.asarray([[features[name] for name in self.feature_order]], dtype=np.float64)
        extracted = perf_counter()
        score = int(probability_to_scores(self.estimator.predict_proba(row)[0, 1]))
        predicted = perf_counter()
        report = {
            "format": "ledgershield-report-v1", "payment": payment.model_dump(), "assessorMSP": assessor,
            "score": score, "modelVersion": self.version, "modelDigest": self.digest,
            "featureSchemaVersion": self.schema, "cutoff": cutoff.model_dump(),
            # Observations are not attributable model contributions.
            "explanation": {"method": "observed-context-v1", "features": []},
        }
        indicators = []
        if features["receiver_in_volume_paise_24h"]:
            indicators.append(f"The receiver received {features['receiver_in_volume_paise_24h']} paise in the prior 24-hour window.")
        if not features["sender_has_outgoing_24h"]:
            indicators.append("No settled sender outflow appears in the supplied 24-hour window.")
        if features.get("receiver_path_to_sender_10m"):
            indicators.append("The candidate would close a directed path of at most three recent settled payments.")
        if features.get("sender_temporal_two_hop_sources_10m"):
            indicators.append(f"The bounded search found {features['sender_temporal_two_hop_sources_10m']} time-ordered two-hop sources upstream of the sender.")
        if features.get("sender_received_to_candidate_ratio_10m", 0) >= 0.8:
            indicators.append("Recent settled receipts cover at least 80% of the proposed amount.")
        if not indicators:
            indicators.append("No listed context indicators were observed in the supplied history.")
        return {"riskScore": score, "modelVersion": self.version, "modelDigest": self.digest,
                "featureSchemaVersion": self.schema, "ledgerCutoff": cutoff.model_dump(), "features": features,
                "observedIndicators": indicators, "assessmentReport": report, "reportHash": report_digest(report),
                "timings": {"featureExtractionMs": (extracted - started) * 1000,
                            "predictionMs": (predicted - extracted) * 1000}}


def load_bundle(directory: Path, trusted_sha256: str) -> LocalModel:
    """Require a separately configured operator pin before pickle-based deserialization."""
    text_pattern(trusted_sha256, HEX)
    manifest = json.loads((directory / "manifest.json").read_text(encoding="utf-8"))
    if manifest["bundleVersion"] != 1 or manifest["preprocessing"] != "identity-float64-v1":
        raise ValueError("Unsupported model bundle")
    schema = manifest["featureSchemaVersion"]
    ordering = FEATURES_BY_SCHEMA[schema]
    if tuple(manifest["featureOrder"]) != ordering:
        raise ValueError("Unexpected feature order")
    if manifest["dependencies"]["scikit-learn"] != version("scikit-learn"):
        raise ValueError("Incompatible scikit-learn version")
    data = (directory / "model.joblib").read_bytes()
    digest = hashlib.sha256(data).hexdigest()
    if not compare_digest(digest, trusted_sha256) or digest != manifest["modelDigest"]:
        raise ValueError("Model artifact digest mismatch")
    if manifest["modelVersion"] != f"ls-rf-{schema}-{digest[:12]}":
        raise ValueError("Unexpected model version")
    artifact = joblib.load(io.BytesIO(data))
    model = artifact["model"]
    if (artifact["preprocessing"] != manifest["preprocessing"] or artifact["featureSchemaVersion"] != schema
            or tuple(artifact["featureOrder"]) != ordering or not isinstance(model, RandomForestClassifier)
            or model.n_features_in_ != len(ordering) or model.classes_.tolist() != [0, 1]):
        raise ValueError("Artifact does not match its manifest")
    return LocalModel(model, ordering, manifest["modelVersion"], digest, schema)
