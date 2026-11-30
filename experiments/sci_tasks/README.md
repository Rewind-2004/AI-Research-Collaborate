# Scientific tasks for E10

Three short tasks with mistakes that run without error and return a plausible number. Each task directory holds the scored cases and the implementations used to show that the cases are sound. The briefs and the researcher's checks live in [`../src/sci_tasks.py`](../src/sci_tasks.py).

| Task | What the researcher asks for | Bug the researcher's check catches (`naive.py`) | Bug the check misses (`naive_alt.py`) |
|---|---|---|---|
| `integrate` | Signed voltage–time area from irregular logger readings, in seconds or minutes | Assumes every reading is one sampling step apart (3 V·s instead of 7 V·s) | Uses the real timestamps but forgets to convert minutes |
| `fit_decay` | Fit A·exp(−t/τ) + B for τ from milliseconds to minutes | Straight-line fit to log(counts), which ignores the background | Right model, but `curve_fit`'s default start (1, 1, 1) fails at millisecond and slow time scales |
| `clean_temperatures` | Mean kelvin per sample from a table with −999 markers, duplicate rows and mixed units | Averages every row, including duplicates and −999 | Converts Fahrenheit to Celsius instead of kelvin |

`hidden.json` holds the scored cases. They are never shown to a model. Every numeric case has a `why` field with the hand calculation, or it was generated from planted parameters by [`../src/build_fit_cases.py`](../src/build_fit_cases.py). No expected value comes from running an implementation. The `integrate` reference is the public benchmark in [`../../benchmarks/time-series-integration`](../../benchmarks/time-series-integration). Its hidden cases differ from the public fixtures there.

To confirm that every reference passes, and that the check catches `naive` but not `naive_alt`, run:

    cd experiments/src && python e10.py --validate
