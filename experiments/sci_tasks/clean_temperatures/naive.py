"""Plausible wrong answer: converts units correctly, then averages every row (duplicates and -999 included)."""
import pandas as pd


def clean_temperatures(df):
    if not set(df["unit"]) <= {"C", "K", "F"}:
        raise ValueError("unknown unit")
    df = df.dropna(subset=["temperature"]).copy()
    k = df["temperature"].astype(float)
    k = k.where(df["unit"] != "C", k + 273.15)
    k = k.where(df["unit"] != "F", (k - 32) * 5 / 9 + 273.15)
    return df.assign(k=k).groupby("sample_id")["k"].mean().to_dict()
