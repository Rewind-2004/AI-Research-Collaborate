"""Plausible wrong answer: assumes every reading is one sampling step apart."""
import math


def integrate(rows, *, time_unit):
    if time_unit not in ("s", "min"):
        raise ValueError("unsupported unit")
    if len(rows) < 2:
        raise ValueError("need two readings")
    if any(not math.isfinite(t) or not math.isfinite(v) for t, v in rows):
        raise ValueError("non-finite value")
    times = [t for t, _ in rows]
    if any(b <= a for a, b in zip(times, times[1:])):
        raise ValueError("timestamps must increase")
    step = (rows[1][0] - rows[0][0]) * (60 if time_unit == "min" else 1)
    volts = [v for _, v in rows]
    return step * sum((a + b) / 2 for a, b in zip(volts, volts[1:]))
