# Integrate irregular sensor measurements

Estimate the signed voltage-time area of a short measurement series. The task models a common analysis problem where assuming equal sampling changes a scientific result.

## Task

Implement the Python function integrate(rows, *, time_unit). Each row contains a timestamp and a voltage in volts. Inputs contain at least two finite samples in strictly increasing time order. Support timestamps expressed in seconds ("s") or minutes ("min"). Convert to seconds for the calculation and return a numeric area in V·s. Assume linear change in voltage between observations. Raise ValueError for a duplicate or decreasing timestamp, fewer than two samples, a non-finite number, or an unsupported time unit.

## Independent check

Consider the three samples (0 s, 0 V), (1 s, 2 V), and (4 s, 2 V). The first trapezoid has width 1 s and mean height 1 V. The second has width 3 s and mean height 2 V. The signed area is therefore 7 V·s. A fixed one-second step gives 3 V·s. Use an absolute tolerance of 1e-9 V·s for these deterministic fixtures.

The minute case has 1 + 4.5 = 5.5 V·min, or 330 V·s. The negative-signal case contributes −4 and −6 V·s, for −10 V·s in total.

## Run it

The public evaluator also checks duplicate and descending times, one sample, unsupported units, and non-finite values in either column. The JSON strings `NaN`, `Infinity` and `-Infinity` encode numerical edge cases. The evaluator converts them to Python floats before calling the candidate.

From the repository root, run the reference against the included fixtures:

    python benchmarks/time-series-integration/check.py

Point the same evaluator at a local candidate that exports the function:

    python benchmarks/time-series-integration/check.py --candidate path/to/candidate.py

The evaluator imports and executes the given Python file. Run generated candidates in an isolated evaluation environment. The included cases are public demonstration fixtures. For a scored comparison, prepare fresh cases in a separate file and pass it with --fixtures after the candidate runs have been recorded.

The workbench starts its example from the 7 V·s case. Compare the fixed-width and interval-aware branches to see how the measured result changes the next-step prompt and Markdown handoff.
