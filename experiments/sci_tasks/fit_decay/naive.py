"""Plausible wrong answer: a straight-line fit to log(counts), which ignores the background."""
import numpy as np


def fit_decay(t, counts):
    t = np.asarray(t, dtype=float)
    y = np.asarray(counts, dtype=float)
    if t.shape != y.shape or t.size < 5 or not (np.isfinite(t).all() and np.isfinite(y).all()):
        raise ValueError("bad input")
    slope, intercept = np.polyfit(t, np.log(y), 1)
    return float(np.exp(intercept)), float(-1 / slope), 0.0
