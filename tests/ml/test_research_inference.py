import hashlib
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import httpx
import numpy as np
import pandas as pd
from pydantic import ValidationError
from sklearn.ensemble import RandomForestClassifier

from ledgershield_ml.experiment import build_cases, save_bundle, validate_panels
from ledgershield_ml.inference import load_bundle
from ledgershield_ml.main import create_app
from ledgershield_ml.report_integrity import report_digest
from ledgershield_ml.schemas import AssessmentRequest
from ledgershield_ml.scoring import probability_to_scores
from ledgershield_ml.synthetic import DatasetConfig, generate_dataset
from ledgershield_ml.temporal import GRAPH_FEATURES, GRAPH_SCHEMA


class DatasetTests(unittest.TestCase):
    def test_generator_is_reproducible_and_panels_are_chronological(self):
        config = DatasetConfig(count=1000)
        first = generate_dataset(config)
        second = generate_dataset(config)
        pd.testing.assert_frame_equal(first, second)
        validate_panels(first)
        self.assertEqual(len(first), 1000)
        self.assertTrue(all(first.groupby("episode")["label"].nunique() == 1))
        self.assertSetEqual(set(first[first.label == 1].scenario), {"chain", "circle", "fan_in", "fan_out", "forward"})
        self.assertTrue({"circle", "fan_in"} <= set(first[first.label == 0].scenario))

    def test_same_heldout_seed_with_different_training_seed_resimulates_prior_panels(self):
        first = generate_dataset(DatasetConfig(count=1000))
        second = generate_dataset(DatasetConfig(count=1000, seed=445))
        identity = ["senderAccountId", "receiverAccountId", "amountPaise", "scenario", "label"]
        pd.testing.assert_frame_equal(first[first.split == "test"][identity], second[second.split == "test"][identity])
        self.assertFalse(first[first.split == "train"][identity].equals(second[second.split == "train"][identity]))

    def test_score_is_bounded_with_half_up_mapping(self):
        np.testing.assert_array_equal(probability_to_scores([0, 0.59994, 0.59995, 0.60001, 1]), [0, 5999, 6000, 6000, 10000])


class InferenceTests(unittest.IsolatedAsyncioTestCase):
    @classmethod
    def setUpClass(cls):
        cls.temp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(cls.temp.cleanup)
        cls.directory = Path(cls.temp.name) / "graph"
        x = np.random.default_rng(32).random((24, len(GRAPH_FEATURES)))
        forest = RandomForestClassifier(n_estimators=4, random_state=33).fit(x, np.tile([0, 1], 12))
        save_bundle(cls.directory, forest, {"schema": GRAPH_SCHEMA, "featureOrder": list(GRAPH_FEATURES)}, {}, 33)
        cls.pin = hashlib.sha256((cls.directory / "model.joblib").read_bytes()).hexdigest()
        cls.model = load_bundle(cls.directory, cls.pin)
        frame = generate_dataset(DatasetConfig(count=300))
        cases, edges = build_cases(frame[frame.split == "test"])
        payment, cutoff, _ = next(case for case in cases[20:] if case[0].senderMSP == case[0].receiverMSP)
        cls.payload = {"payment": payment.model_dump(), "reservationPosition": cutoff.model_dump(),
                       "history": [edge.model_dump() for edge in edges if edge.order < cutoff.order]}
        cls.tokens = {"Org1MSP": "a" * 64, "Org2MSP": "b" * 64}

    def test_unpinned_bytes_are_never_deserialized(self):
        with patch("ledgershield_ml.inference.joblib.load") as deserialize:
            with self.assertRaisesRegex(ValueError, "digest mismatch"):
                load_bundle(self.directory, "0" * 64)
            deserialize.assert_not_called()

    def test_model_returns_deterministic_score_and_integrity_bound_report(self):
        request = AssessmentRequest.model_validate(self.payload)
        bank = request.payment.senderMSP
        response = self.model.assess(request, bank)
        self.assertEqual({k: v for k, v in response.items() if k != "timings"},
                         {k: v for k, v in self.model.assess(request, bank).items() if k != "timings"})
        self.assertTrue(0 <= response["riskScore"] <= 10_000)
        self.assertEqual(response["modelDigest"], self.pin)
        self.assertEqual(response["ledgerCutoff"], self.payload["reservationPosition"])
        self.assertEqual(response["reportHash"], report_digest(response["assessmentReport"]))
        self.assertNotEqual(response["reportHash"], report_digest({**response["assessmentReport"],
                                                                  "score": (response["riskScore"] + 1) % 10_001}))

    async def test_api_preserves_health_and_unavailable_model_fails_closed(self):
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=create_app()), base_url="http://testserver") as client:
            self.assertEqual((await client.get("/health")).json(), {"status": "ok"})
            self.assertEqual((await client.get("/v1/models")).json(), {"available": False})
            self.assertEqual((await client.post("/v1/assessments", json=self.payload)).status_code, 503)

    async def test_api_authenticates_bank_rejects_invalid_payload_and_scores(self):
        bank = self.payload["payment"]["senderMSP"]
        alternate = "Org2MSP" if bank == "Org1MSP" else "Org1MSP"
        headers = {"Authorization": f"Bearer {self.tokens[bank]}"}
        transport = httpx.ASGITransport(app=create_app(self.model, self.tokens))
        async with httpx.AsyncClient(transport=transport, base_url="http://testserver") as client:
            self.assertTrue((await client.get("/v1/models")).json()["available"])
            self.assertEqual((await client.post("/v1/assessments", json=self.payload)).status_code, 401)
            unauthorized = await client.post("/v1/assessments", json=self.payload,
                                             headers={"Authorization": f"Bearer {self.tokens[alternate]}"})
            self.assertEqual(unauthorized.status_code, 403)
            for invalid in ({**self.payload, "history": [self.payload["history"][0]] * 2},
                            {**self.payload, "payment": {**self.payload["payment"], "amountPaise": "-10"}},
                            {**self.payload, "assessorMSP": alternate}):
                self.assertEqual((await client.post("/v1/assessments", json=invalid, headers=headers)).status_code, 422)
            valid = await client.post("/v1/assessments", json=self.payload, headers=headers)
            self.assertEqual(valid.status_code, 200)
            self.assertEqual(valid.json()["assessmentReport"]["assessorMSP"], bank)

    def test_api_can_only_accept_status_aware_records_and_exact_positions(self):
        with self.assertRaises(ValidationError):
            AssessmentRequest.model_validate({**self.payload, "reservationPosition": {"blockNumber": "01", "transactionPosition": 0}})
        event = self.payload["history"][0]
        with self.assertRaises(ValidationError):
            AssessmentRequest.model_validate({**self.payload, "history": [{**event, "status": "SETTLED", "settledAt": None}]})
