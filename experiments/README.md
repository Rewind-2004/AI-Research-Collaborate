# AI Coding Support for Researchers: experiments

This folder is the evidence behind the [Research Compass website](../index.html). The site's guide is [docs/guide.md](../docs/guide.md); a results summary is in [docs/results.md](../docs/results.md). Run the commands below from this folder.

Does a structured prompting workflow help an LLM write correct research code?
We compare the three workflows from the proposal on public coding benchmarks:

| Workflow | What the model gets | Calls |
|---|---|---|
| **A Baseline** | the task | 1 |
| **B Checklist** | task + explicit checks (requirements, edge cases, trace examples) | 1 |
| **C Multi-perspective** | A's answer reviewed separately for *scientific validity, reliability, reproducibility, creativity*, then a synthesis step rewrites it | 6 |

## Experiments

| | Question | Setup |
|---|---|---|
| **E1** | Which workflow gives the most correct code, and at what cost? Is it reproducible? | A/B/C, 60 tasks (30 HumanEval+ / 30 DS-1000), 2 runs each |
| **E2** | Does pasting a lot of unrelated repository code hurt? | A/B/C with ~4k tokens of unrelated functions before the task |
| **E3** | Do longer, more detailed instructions help? | B and C with long instructions vs short ones |
| **E4** | Does giving background knowledge (docs, formulas) help? | 90 DS-1000 tasks; no docs / relevant docs / irrelevant docs of equal length |
| **E5** | Can C be fixed cheaply? (follow-up to E1) | re-run only C's synthesis on E1's drafts and reviews with a format-preserving prompt; plus a "keep the draft if all reviewers say *No issues*" rule (no new calls) |
| **E6** | Does feedback from *running the code* beat self-review? Does an automatic format check help? | reuses E1's drafts. **D** = run the code on the task's *visible* examples (HumanEval docstring examples, DS-1000 setup code), send the error back, ≤2 fix rounds. **Format guard** = static lint (redefined inputs, missing `def`) + 1 re-ask, applied to A and C. Hidden tests only score. |
| **E7** | Are terse instructions enough? | B and C with Chain-of-Draft style instructions (≤5 words per check) |
| **E8** | How many runs are needed? | A and B, seeds 2–4 (5 runs with E1) |
| **E9** | Is C's advice correct? useful? | every E1 review that raises an issue is rated by an LLM judge (Muse; sees the reference solution and the draft's test result) on *correct* (yes/partly/no) and *useful* (high/low/none); 40 judge items re-rated with another seed; blinded human sheet for 40 reviews |
| **E10** | Does reviewing the *plan* before coding help on scientific tasks? | 3 scientific tasks with hidden hand-computed cases ([`sci_tasks/`](sci_tasks/)). **A** plain, **P** the website's six-lens plan review then code, **T** researcher's check stated in the prompt, **TP** check plus plan review, **D** T's answer + format check + run the check, exact error back (≤2 rounds). Results pending; see [docs/results.md](../docs/results.md#e10-plan-review-on-scientific-tasks). |

Correctness is measured by **running the benchmark's unit tests** on the generated code (pass@1).

## Results (qwen2.5-coder 7B local / Meta Muse Spark 1.2)

| | 7B | Muse |
|---|---|---|
| E1 workflows | A 54% · B 49% · C 43% (p=0.001); C breaks DS-1000 format | A 85% · B 82.5% · C 82.5% (n.s.) |
| E1 self-review | fixed 1, broke 14; 96% "No issues" | fixed 0, broke 3; 71% "No issues" |
| E1 cost of C | 8x tokens, 3x time | 6.4x tokens, 6x time ($3.25 vs $0.56 / 100 tasks) |
| E2 unrelated 4k context | no accuracy change, 12–18x input tokens | no change, 2x price |
| E4 relevant docs | no effect (46% = 46%) | 84% → 88% (n.s.) |
| E5 fixes for C | 43% → 52% (p≤0.007), not above A | no effect |
| **E6 D (execution feedback)** | **57.5%, best**; fixed 4, broke 0 (D vs C p<0.001) | 86% vs A 85% |
| **E6 format guard** | C 43% → 50% (p=0.008) | never triggered |
| E3/E7 prompt length | terse ≥ short ≥ long (n.s.), long 2.8x time | terse ≥ short ≥ long (n.s.) |
| E8 5 runs | single-run A−B gap 3–22 pts; 5 runs: B worse (59% vs 48%, p<0.001) | 40% of single-run A-vs-B comparisons get the ranking wrong or tie |
| **E9 advice rating** | 7 of 480 reviews raise an issue; 98% "No issues" on failing drafts; 0% of claims true and needed | 337 claims: 28% wrong, 39% partly true, 31% true but not needed, **2%** point at a real error; named the bug on 4/18 failing drafts, synthesis fixed 0 |

Meta API spend for all Muse runs: ≈$23 (E9 judge $1.55) (ledger: `results/muse_spend.csv`; client-side guard `MUSE_BUDGET_USD`, default $40).

## Recommendations: a one-page guide for researchers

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
from format_check import format_check          # src/format_check.py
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

*Limits.* Benchmark tasks are short and well specified; lab code is longer and rarely has tests. Only two models were tested, and the large one used low reasoning effort. Code, data and per-task logs: `src/`, `results/`.

## Data (≈15 MB total, downloaded from Hugging Face)
* `evalplus/humanevalplus`: 164 Python functions with extended edge-case tests
* `xlangai/DS-1000`: data-science problems; we use the NumPy / SciPy / Pandas ones (no TF/PyTorch)
* Tasks whose *reference* solution fails in our environment are dropped (`data/valid_ids.json`, 393/414 kept).

## Models
* Small, local (default): `qwen2.5-coder:7b` via [Ollama](https://ollama.com) (4.7 GB), temperature 0.7.
* Large: Meta `muse-spark-1.2` through Meta's OpenAI-compatible API (reasoning model, `reasoning_effort=low`).
  Put `MUSE_BASE_URL`, `MUSE_API_KEY`, `MUSE_MODEL`, `MUSE_INPUT_PRICE_PER_M`, `MUSE_OUTPUT_PRICE_PER_M` in `.env` (git-ignored; never commit it).
* Claude (optional): any Claude model through the Anthropic API.
* Any OpenAI-compatible endpoint (optional), e.g. Gemini: put `COMPAT_BASE_URL` (e.g. `https://generativelanguage.googleapis.com/v1beta/openai/`) and `COMPAT_API_KEY` in `.env`, then use `--model compat:<model-id>`. `e10.py` asks for any missing key with hidden input instead, so the key never has to be saved in a file or typed into shell history. If the server rejects `seed` or `reasoning_effort`, the client retries without them; `COMPAT_REASONING_EFFORT=""` omits reasoning effort.

## How to run

```bash
python3 -m venv .venv && .venv/bin/pip install -r requirements.txt
ollama pull qwen2.5-coder:7b
cd src && ../.venv/bin/python validate_tasks.py && ../.venv/bin/python build_background.py && cd ..

./run_all_local.sh                       # E4, E1, E3, E2 with the local model (~4 h on an M3 Pro)
cd src && ../.venv/bin/python fix_synthesis.py && cd ..   # E5 (needs E1)

cd src && ../.venv/bin/python run_experiments.py E7 && ../.venv/bin/python run_experiments.py E8 \
       && ../.venv/bin/python test_grounded.py && cd ..          # E6-E8, local model

./run_muse.sh                            # E1-E8 with Meta Muse (needs .env)
cd src && ../.venv/bin/python make_figures.py && cd ..   # two-model figures + results/summary_models.json

export ANTHROPIC_API_KEY=sk-ant-...      # optional: same experiments with Claude
./run_claude.sh                          # default claude-opus-5-5; or ./run_claude.sh claude-sonnet-5-5
```

Then open `notebooks/01…05_*.ipynb` (set `TAG = "claude-opus-5-5"` at the top to analyse the Claude runs).
Figures are written to `figures/` (generated, not tracked). Raw per-task results (code, reviews, tokens, time) go to `results/*.jsonl`.

E10 (plan review vs the guide on scientific tasks; no extra data needed):

If `pip install -r requirements.txt` tries to compile pandas (for example Python 3.14 on Windows), install `requirements-e10.txt` instead; E10 needs only numpy, scipy, pandas and requests.

```bash
cd src
../.venv/bin/python e10.py --validate                         # tasks are sound, no model
../.venv/bin/python e10.py --seeds 0 1 2 3 4 5 6 7 8 9         # local model
../.venv/bin/python e10.py --model muse-spark-1.2 --seeds 0 1 2 3 4 5 6 7 8 9 --workers 8
../.venv/bin/python e10.py --analyse --model muse-spark-1.2   # results/summary_E10__muse-spark-1.2.json
../.venv/bin/python e10.py --model mock-naive --results-dir /tmp/e10   # dry run without an API
python -m unittest discover -s ../tests                        # E10 checks used in CI
```

E9 (advice rating):

```bash
cd src && ../.venv/bin/python rate_advice.py --judge && ../.venv/bin/python rate_advice.py --judge --repeat 40
../.venv/bin/python rate_advice.py --make-sheet      # rating/advice_rating.html for the human check
../.venv/bin/python rate_advice.py --analyse         # figures/e9_advice.*, results/summary_E9.json
```
Human check: each rater opens `rating/advice_rating.html`, rates the 40 reviews, clicks *Download CSV* and saves it in `rating/`, then re-runs `--analyse`.

## Layout
```
src/benchmarks.py        load tasks + build test programs
src/execute.py           run generated code against tests (subprocess, timeout)
src/llm.py               Ollama / Claude client, logs tokens + time
src/workflows.py         the three workflows (prompts live here)
src/run_experiments.py   E1–E4 (resumable)
src/build_background.py  documentation snippets for E4
src/fix_synthesis.py     E5: re-run C's synthesis with a format-preserving prompt
src/rate_advice.py       E9: LLM-judge + human rating of C's reviews
src/format_check.py      static format check from the recommendations (step 2), no model call
                         (the website's checks.js is a browser port)
src/e10.py               E10: plan review vs the guide on scientific tasks (run, --analyse, --validate)
src/sci_tasks.py         E10 task briefs, researcher checks and trap keywords
src/build_fit_cases.py   writes sci_tasks/fit_decay/hidden.json from planted parameters
src/test_grounded.py     E6: workflow D (execution feedback) and the format guard
src/make_figures.py      two-model figures (m_*, r1-r5_*) + results/summary_models.json
src/analysis.py          plotting / stats helpers for notebooks
notebooks/               one notebook per experiment
data/                    benchmark files (HumanEval+, DS-1000) + valid task ids
results/                 per-task results (*.jsonl), summaries, Muse spend ledger
rating/                  blinded human rating sheet for E9 (open advice_rating.html, save CSVs here)
sci_tasks/               E10 tasks: hidden cases, reference and two plausible wrong implementations each
tests/                   E10 checks that need no model (run in CI)
```
