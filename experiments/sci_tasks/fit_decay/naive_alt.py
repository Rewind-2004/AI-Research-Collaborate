"""Plausible wrong answer: the right model, but curve_fit's default starting values (1, 1, 1)."""
import numpy as np
from scipy.optimize import curve_fit


def fit_decay(t, counts):
    t = np.asarray(t, dtype=float)
    y = np.asarray(counts, dtype=float)
    if t.shape != y.shape or t.size < 5 or not (np.isfinite(t).all() and np.isfinite(y).all()):
        raise ValueError("bad input")
    (a, tau, b), _ = curve_fit(lambda x, a, tau, b: a * np.exp(-x / tau) + b, t, y, maxfev=5000)
    return float(a), float(tau), float(b)
