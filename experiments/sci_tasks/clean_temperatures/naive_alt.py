"""Plausible wrong answer: follows the cleaning rules but converts Fahrenheit to Celsius, not kelvin."""
import pandas as pd


def clean_temperatures(df):
    if not set(df["unit"]) <= {"C", "K", "F"}:
        raise ValueError("unknown unit")
    df = df.drop_duplicates(subset=["sample_id", "replicate"])
    df = df[df["temperature"].notna() & (df["temperature"] != -999)].copy()
    k = df["temperature"].astype(float)
    k = k.where(df["unit"] != "C", k + 273.15)
    k = k.where(df["unit"] != "F", (k - 32) * 5 / 9)
    return df.assign(k=k).groupby("sample_id")["k"].mean().to_dict()
