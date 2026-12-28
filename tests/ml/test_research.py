import unittest

import numpy as np

from ledgershield_ml.research import FEATURES, NEIGHBORHOOD, PATH_AND_CYCLE, TEMPORAL_FLOW, THRESHOLDS, workload
from ledgershield_ml.temporal import BASELINE_FEATURES, GRAPH_FEATURES


class ResearchProtocolTests(unittest.TestCase):
    def test_each_graph_feature_belongs_to_one_category(self):
        additions = NEIGHBORHOOD + TEMPORAL_FLOW + PATH_AND_CYCLE
        self.assertCountEqual(additions, GRAPH_FEATURES[len(BASELINE_FEATURES):])
        self.assertEqual(len(set(additions)), len(additions))
        for category in ("neighborhood", "temporalFlow", "pathCycle"):
            self.assertEqual(FEATURES[category][:len(BASELINE_FEATURES)], BASELINE_FEATURES)

    def test_review_workload_uses_the_inclusive_fabric_score_boundary(self):
        y = np.array([0, 0, 1, 1])
        p = np.array([0.15, 0.6, 0.5999, 0.61])
        result = workload(y, p, 6000)
        self.assertIn(6000, THRESHOLDS)
        self.assertEqual(result["confusionMatrix"], [[1, 1], [1, 1]])
        self.assertEqual(result["flagged"], 2)
        self.assertEqual(result["reviewShare"], 0.5)
