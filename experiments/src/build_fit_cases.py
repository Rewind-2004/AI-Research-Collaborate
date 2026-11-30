"""Write sci_tasks/fit_decay/hidden.json from planted parameters (E10).

The expected answer of each case is the parameter set used to generate the data, so it is
independent of any fitting code. The noisy case stores its noise values, so the file does
not depend on NumPy's random generator staying the same across versions.

    python build_fit_cases.py
"""
import json
from pathlib import Path

import numpy as np

OUT = Path(__file__).resolve().parent.parent / "sci_tasks" / "fit_decay" / "hidden.json"


def planted(name, a, tau, b, t, rel_tol, abs_tol, noise=None, why=""):
    t = np.asarray(t, float)
    y = a * np.exp(-t / tau) + b + (0 if noise is None else noise)
    return {"name": name, "args": {"t": t.round(12).tolist(), "counts": y.round(12).tolist()},
            "expected": [a, tau, b], "rel_tol": rel_tol, "abs_tol": abs_tol, "why": why}


def main():
    noise = np.random.default_rng(7).normal(0, 1.0, 120).round(6)
    cases = [
        planted("seconds_scale", 5, 2, 1, np.linspace(0, 15, 60), 1e-4, [1e-4, 1e-4, 1e-4],
                why="tau near 1: easy starting point"),
        planted("milliseconds_scale", 1200, 0.004, 30, np.linspace(0, 0.03, 80), 1e-4, [1e-3, 1e-8, 1e-3],
                why="tau = 4 ms: default starting values are ~250x off"),
        planted("slow_decay", 2.5, 350, 0.5, np.linspace(0, 2500, 100), 1e-4, [1e-5, 1e-3, 1e-5],
                why="tau = 350 s"),
        planted("no_background", 80, 12, 0, np.linspace(0, 90, 45), 1e-4, [1e-3, 1e-3, 1e-3],
                why="B = 0 still has to be fitted, not assumed"),
        planted("irregular_times", 40, 3, 5,
                [0, 0.1, 0.3, 0.6, 1, 1.5, 2.2, 3, 4, 5.5, 7, 9, 12, 15, 20, 25], 1e-4, [1e-3, 1e-4, 1e-3],
                why="unevenly spaced sampling times"),
        planted("noisy_counts", 100, 5, 10, np.linspace(0, 40, 120), 0.05, [0, 0, 0.6], noise=noise,
                why="Gaussian noise (sd 1); a least-squares fit recovers A and tau within 5%"),
        {"name": "length_mismatch", "args": {"t": [0, 1, 2, 3, 4, 5], "counts": [5, 4, 3, 2, 1]}, "error": "ValueError"},
        {"name": "too_few_points", "args": {"t": [0, 1, 2, 3], "counts": [8, 4, 2, 1]}, "error": "ValueError"},
        {"name": "nan_count", "args": {"t": [0, 1, 2, 3, 4, 5], "counts": [9, 6, float("nan"), 3, 2, 2]}, "error": "ValueError"},
        {"name": "infinite_time", "args": {"t": [0, 1, 2, 3, 4, float("inf")], "counts": [9, 6, 4, 3, 2, 2]}, "error": "ValueError"},
    ]
    OUT.write_text("[\n" + ",\n".join(json.dumps(c) for c in cases) + "\n]\n")
    print(f"wrote {len(cases)} cases to {OUT}")


if __name__ == "__main__":
    main()
