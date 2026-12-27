import json
import unittest
from pathlib import Path

from ledgershield_ml.report_integrity import report_digest, serialize_report


class ReportIntegrityTests(unittest.TestCase):
    def test_shared_canonical_vectors(self):
        path = Path(__file__).resolve().parents[1] / "fixtures" / "report-vectors.json"
        vectors = json.loads(path.read_text(encoding="utf-8"))
        for vector in vectors:
            self.assertEqual(serialize_report(vector["report"]), vector["canonical"])
            self.assertEqual(report_digest(vector["report"]), vector["sha256"])
        self.assertNotEqual(vectors[0]["sha256"], vectors[1]["sha256"])
