# A one-page guide for researchers who code with AI

The website's workbench walks through these steps on your own task: [Research Compass](../index.html). The evidence behind each step is summarised in [results.md](results.md).

These four steps held up in 9 controlled experiments with a small (qwen2.5-coder 7B, local) and a large (Meta Muse Spark 1.2) model on HumanEval+ and DS-1000 (NumPy / SciPy / Pandas). Correctness was always measured by running unit tests.

**Plain prompt → format check → run your test → fix with the error.** Re-run the check and the test after every fix. Make extra calls only when something fails.

### 1. Ask plainly
State what the code must do, the **exact inputs** (names, types, shapes, units), the **output**, and the **format** you need back. Paste only the code the task touches.

````
I have a pandas DataFrame `df` with columns `t` (seconds) and `counts`. Write a function
`fit_decay(df)` that fits counts = A * exp(-t / tau) and returns (A, tau) as floats.
`df` already exists: do not create example data. Return only the function in one ```python block.
````

*Evidence.* The plain prompt was the best or tied workflow on both models. A good-practice checklist, long detailed instructions, or asking for reviews from four "perspectives" added no accuracy and cost up to 8× the tokens. Pasting 4k tokens of unrelated project code did not hurt accuracy, but it doubled the API price.

### 2. Check the format automatically
Before you read the code, run a cheap static check. Is it valid Python? Does it define the function you asked for? Does it **overwrite your input variables**, for example by re-creating example data? If the check fails, re-ask once and paste the problem.

```python
from format_check import format_check          # experiments/src/format_check.py
problem = format_check(code, func="fit_decay", inputs=["df"])
if problem:
    ask_again(problem)                           # one re-ask
```

*Evidence.* On the small model, most failures of the multi-step workflow were format damage, not logic: the rewritten code replaced the real input with the example data. The check lifted that workflow from 43% to 50% of tasks (8 fixed, 0 broken). On the large model it never fired, so it costs nothing.

### 3. Run it on one test you trust
Write a check whose answer you know *without* the code:
- a **known value**: a textbook case, a published number, or a case you work out by hand;
- **synthetic data** with a planted answer: simulate with A = 5, tau = 2 and fit;
- an **invariant**: totals preserved, symmetry, shapes, units, probabilities that sum to 1.

```python
t = np.linspace(0, 10, 200)
df = pd.DataFrame({"t": t, "counts": 5 * np.exp(-t / 2)})
A, tau = fit_decay(df)
assert abs(A - 5) < 1e-3 and abs(tau - 2) < 1e-3
```

Keep this check out of your first prompt, and make it cover the range: if a parameter can vary by orders of magnitude, check more than one scale. In E10, stating one check (tau = 2 s) in the prompt led 9 of 20 answers, across two models, to hard-code a starting tau that passes it but fails at tau = 350 s. None of 40 answers written without the check in view did that. Running the check after a plain prompt was the best workflow on both models; see [results.md](results.md#e10-plan-review-on-scientific-tasks).

*Evidence.* Running the code and sending back the error was the best workflow on the small model (57.5% vs. 54% for the plain prompt). It fixed 4 wrong answers and broke none. The large model already passes the examples in the task 99% of the time. Its remaining bugs run without error and give a plausible wrong answer, so only *your own* test with a known answer catches them.

### 4. Fix with the exact error
Paste the exact message, not a summary. Re-run steps 2–3 after each fix. After **two** failed rounds, stop and read the code yourself.

```
My test failed:
  AssertionError: fit_decay(df) gave tau=0.5, expected 2.0
Test: <paste the test>. Fix the function; keep its name and inputs.
```

*Evidence.* Specific feedback works; vague feedback does not. Extra calls happen only when a check fails: on 22.5% of tasks for the small model, and under 1% for the large one.

### Two don'ts
**Don't ask the model to review its own code.** In 480 reviews per model, self-review fixed 1 wrong answer and broke 14 correct ones on the small model, and fixed 0 and broke 3 on the large one. An LLM judge with the reference solution rated the large model's 337 complaints: 28% were wrong and only 2% pointed at a real error. Most of the rest were true but not needed (style, or inputs the task rules out).

**Don't compare prompts or models on one run.** On the same 60 tasks, the same prompt moved by 3 to 22 points from run to run (small model). Use **≥3 runs**, the **same tasks** for each variant, and a paired test. Two runs said "no difference"; five runs showed the checklist prompt was clearly worse (59% vs. 48%, p < 0.001).

*Limits.* Benchmark tasks are short and well specified; lab code is longer and rarely has tests. Only two models were tested, and the large one used low reasoning effort. Code, data and per-task logs: [`experiments/src/`](../experiments/src/), [`experiments/results/`](../experiments/results/).

## What about asking AI to review my plan first?

E9 tested AI review of finished code and found little value. Reviewing a plan before any code exists is a different question, and the website offers it as an optional, experimental feature. E10 compares that plan review with the steps above on three scientific tasks whose bugs run without error ([design](results.md#e10-plan-review-on-scientific-tasks)). Until E10 reports, treat review findings as ideas for checks and confirm each one with step 3.
