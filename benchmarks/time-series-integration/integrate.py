"""Reference implementation for the irregular time-series benchmark."""

import math


def integrate(rows, *, time_unit):
    """Return signed voltage-time area in V·s using the trapezoidal rule."""
    if time_unit not in ('s', 'min'):
        raise ValueError("time_unit must be 's' or 'min'")
    if len(rows) < 2:
        raise ValueError('At least two samples are required')
    if any(not math.isfinite(t) or not math.isfinite(v) for t, v in rows):
        raise ValueError('Samples must be finite')

    seconds_per_unit = 60 if time_unit == 'min' else 1
    areas = []
    for (left_time, left_voltage), (right_time, right_voltage) in zip(rows, rows[1:]):
        width_in_seconds = (right_time - left_time) * seconds_per_unit
        if width_in_seconds <= 0:
            raise ValueError('Timestamps must be strictly increasing')
        areas.append(width_in_seconds * (left_voltage + right_voltage) / 2)
    return math.fsum(areas)
