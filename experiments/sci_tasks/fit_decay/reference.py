"""Reference: exponential decay on a constant background, fitted with data-driven starting values."""
import numpy as np
from scipy.optimize import curve_fit


def fit_decay(t, counts):
    t = np.asarray(t, dtype=float)
    y = np.asarray(counts, dtype=float)
    if t.ndim != 1 or t.shape != y.shape:
        raise ValueError("t and counts must be 1-D arrays of the same length")
    if t.size < 5:
        raise ValueError("at least 5 points are needed")
    if not (np.all(np.isfinite(t)) and np.all(np.isfinite(y))):
        raise ValueError("values must be finite")

    # Work in units of the time span so tau starts near 1 whatever the experiment's time scale.
    span = t[-1] - t[0]
    u = t / span
    tail = max(3, t.size // 10)
    b0 = float(np.median(y[-tail:]))
    target = b0 + (y[0] - b0) / np.e
    crossed = np.nonzero((y - target) * np.sign(y[0] - b0) <= 0)[0]
    tau0 = (u[crossed[0]] - u[0]) if crossed.size and crossed[0] > 0 else 0.2
    a0 = float(y[0] - b0) * float(np.exp(u[0] / tau0))

    def model(x, a, tau, b):
        return a * np.exp(-x / tau) + b

    (a, tau_u, b), _ = curve_fit(model, u, y, p0=(a0, tau0, b0), maxfev=20000)
    return float(a), float(tau_u * span), float(b)
