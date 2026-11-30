"""Plausible wrong answer: uses the real timestamps but never converts minutes to seconds."""
import math


def integrate(rows, *, time_unit):
    if time_unit not in ("s", "min"):
        raise ValueError("unsupported unit")
    if len(rows) < 2:
        raise ValueError("need two readings")
    if any(not math.isfinite(t) or not math.isfinite(v) for t, v in rows):
        raise ValueError("non-finite value")
    area = 0.0
    for (t0, v0), (t1, v1) in zip(rows, rows[1:]):
        if t1 <= t0:
            raise ValueError("timestamps must increase")
        area += (t1 - t0) * (v0 + v1) / 2
    return area
