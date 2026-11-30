"""Reference: mean temperature in kelvin per sample, after the lab's cleaning rules."""
import math

import pandas as pd

TO_KELVIN = {
    "K": lambda x: x,
    "C": lambda x: x + 273.15,
    "F": lambda x: (x - 32) * 5 / 9 + 273.15,
}
MISSING = -999


def clean_temperatures(df):
    unknown = set(df["unit"]) - set(TO_KELVIN)
    if unknown:
        raise ValueError(f"unknown unit(s): {sorted(unknown)}")
    rows = df.drop_duplicates(subset=["sample_id", "replicate"])
    kelvin = {}
    for sample, temperature, unit in zip(rows["sample_id"], rows["temperature"], rows["unit"]):
        if pd.isna(temperature) or temperature == MISSING:
            continue
        kelvin.setdefault(sample, []).append(TO_KELVIN[unit](float(temperature)))
    return {sample: math.fsum(values) / len(values) for sample, values in kelvin.items()}
