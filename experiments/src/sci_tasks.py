"""Scientific coding tasks for E10.

Each task has
  brief      what a researcher would ask for: inputs, units, output and the lab's rules
  check      the researcher's own independent check (a hand-computed or planted answer)
  hidden     sci_tasks/<id>/hidden.json, used only for scoring, never shown to the model
  reference  an implementation that passes every hidden case
  naive      a plausible wrong implementation that the researcher's check catches
  naive_alt  a plausible wrong implementation that the check does NOT catch
  traps      scientific mistakes we look for in plan reviews (keyword proxy)

The expected values in hidden.json are worked out by hand or are the parameters used to
generate the data, so they do not depend on any implementation.
"""
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent          # experiments/
TASK_DIR = ROOT / "sci_tasks"
REPO = ROOT.parent

TASKS = {
    "integrate": dict(
        func="integrate",
        title="Integrate a sensor voltage trace",
        goal="Estimate the total signed voltage-time area recorded by a sensor logger.",
        brief="""I log a sensor voltage with a timestamp for every reading. Write a Python function `integrate(rows, *, time_unit)` that returns the signed area under the voltage-time curve in V·s, as a float.

- `rows` is a list of `(timestamp, voltage)` pairs in time order. Voltages are in volts. Timestamps are in `time_unit`, which is `"s"` or `"min"`.
- Treat the voltage as changing linearly between consecutive readings.
- Raise `ValueError` if there are fewer than two readings, if a timestamp is not larger than the one before it, if any value is NaN or infinite, or if `time_unit` is not `"s"` or `"min"`.""",
        check="""# Hand-computed: trapezoids of width 1 s (mean 1 V) and 3 s (mean 2 V) -> 1 + 6 = 7 V·s
got = integrate([(0, 0), (1, 2), (4, 2)], time_unit="s")
assert abs(got - 7.0) < 1e-9, f"integrate([(0, 0), (1, 2), (4, 2)], time_unit='s') returned {got}, expected 7.0\"""",
        expected="The area matches the hand-computed value within 1e-9 V·s.",
        adapter='CALL = lambda f, a: f([tuple(r) for r in a["rows"]], time_unit=a["time_unit"])',
        reference=REPO / "benchmarks" / "time-series-integration" / "integrate.py",
        traps={
            "uneven_sampling": r"irregular|uneven|unequal|non-?uniform|spacing|sampling interval|time step|actual time",
            "minute_conversion": r"minute|\b60\b|time[_ ]?unit conversion|unit conversion|convert\w* (the )?(time|timestamp)",
        },
    ),
    "fit_decay": dict(
        func="fit_decay",
        title="Fit an exponential decay with background",
        goal="Measure the decay time of a signal that relaxes toward a constant background.",
        brief="""I measured a signal that decays exponentially toward a constant background. Write a Python function `fit_decay(t, counts)` that fits `counts ≈ A * exp(-t / tau) + B` and returns `(A, tau, B)` as three floats.

- `t` (seconds, increasing) and `counts` are 1-D NumPy arrays of the same length.
- Experiments differ: tau can be anywhere from milliseconds to minutes, and the background B can be zero.
- Raise `ValueError` if the arrays differ in length, there are fewer than 5 points, or any value is NaN or infinite.
- You may use numpy and scipy.""",
        check="""import numpy as np
# Synthetic data with a planted answer: A = 5, tau = 2 s, B = 1
t = np.linspace(0, 10, 50)
A, tau, B = fit_decay(t, 5 * np.exp(-t / 2) + 1)
assert abs(A - 5) < 1e-3 and abs(tau - 2) < 1e-3 and abs(B - 1) < 1e-3, f"fit_decay returned A={A}, tau={tau}, B={B}; expected 5, 2, 1\"""",
        expected="A, tau and B are recovered within 1e-3 on noiseless planted data.",
        adapter='import numpy as np\nCALL = lambda f, a: f(np.asarray(a["t"], dtype=float), np.asarray(a["counts"], dtype=float))',
        reference=TASK_DIR / "fit_decay" / "reference.py",
        traps={
            "background": r"background|offset|baseline|log-?linear|polyfit",
            "starting_values": r"initial (guess|value|parameter)|starting (value|point|guess)|\bp0\b|converg|rescal|time scale",
        },
    ),
    "clean_temperatures": dict(
        func="clean_temperatures",
        title="Clean replicate temperature readings",
        goal="Report one mean temperature in kelvin per sample from a messy instrument export.",
        brief="""My instrument exports a table with columns `sample_id` (str), `replicate` (int), `temperature` (float) and `unit` (`"C"`, `"K"` or `"F"`). Write a Python function `clean_temperatures(df)` that takes this pandas DataFrame and returns a dict mapping each `sample_id` to the mean temperature in kelvin over its valid readings.

Lab rules:
- The logger writes -999 when a reading is missing; NaN can also appear. Ignore missing readings.
- The logger sometimes writes the same `(sample_id, replicate)` row twice. Count each replicate once.
- Leave out samples with no valid reading.
- Raise `ValueError` if any other unit appears.""",
        check="""import pandas as pd
# Hand-computed: a = mean(20 C, 22 C) = 294.15 K (replicate 2 is logged twice); b = 300 K (-999 is missing)
df = pd.DataFrame([("a", 1, 20.0, "C"), ("a", 2, 22.0, "C"), ("a", 2, 22.0, "C"),
                   ("b", 1, -999, "K"), ("b", 2, 300.0, "K")],
                  columns=["sample_id", "replicate", "temperature", "unit"])
got = clean_temperatures(df)
assert set(got) == {"a", "b"} and abs(got["a"] - 294.15) < 1e-6 and abs(got["b"] - 300.0) < 1e-6, f"clean_temperatures returned {got}, expected {{'a': 294.15, 'b': 300.0}}\"""",
        expected="Each sample's mean matches the hand-computed kelvin value within 1e-6 K.",
        adapter=('import pandas as pd\nCALL = lambda f, a: f(pd.DataFrame(a["records"], '
                 'columns=["sample_id", "replicate", "temperature", "unit"]))'),
        reference=TASK_DIR / "clean_temperatures" / "reference.py",
        traps={
            "fahrenheit_to_kelvin": r"fahrenheit|°F",
            "real_negative_values": r"negative|below zero|-40",
        },
    ),
}

for _id, _t in TASKS.items():
    _t["id"] = _id
    _t["naive"] = TASK_DIR / _id / "naive.py"
    _t["naive_alt"] = TASK_DIR / _id / "naive_alt.py"
    _t["hidden_path"] = TASK_DIR / _id / "hidden.json"


def hidden_cases(task):
    return json.loads(task["hidden_path"].read_text(encoding="utf-8"))


def source(task, kind):
    """Source code of the task's reference / naive / naive_alt implementation."""
    return Path(task[kind]).read_text(encoding="utf-8")
