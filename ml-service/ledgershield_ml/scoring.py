"""Probability-to-score mapping shared by evaluation and inference."""

import numpy as np

OPERATIONAL_THRESHOLD = 6_000


def probability_to_scores(probability):
    return np.floor(np.clip(probability, 0, 1) * 10_000 + 0.5).astype(np.int64)
