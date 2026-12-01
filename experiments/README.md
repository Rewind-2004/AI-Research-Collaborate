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
| **E1** | Which workflow gives the most correct code, and at what cost? | A/B/C on 60 tasks (30 HumanEval+, 30 DS-1000), 2 runs each |
| **E2** | Does pasting a lot of unrelated code hurt? | A/B/C with ~4k tokens of unrelated functions before the task |
| **E3** | Do longer, more detailed instructions help? | B and C with long vs short instructions |
| **E4** | Does background knowledge (docs, formulas) help? | 90 DS-1000 tasks with no docs, relevant docs, or irrelevant docs |
| **E5** | Can C be fixed cheaply? | Re-run only C's last step with a prompt that keeps the format, and keep the draft when every reviewer says "No issues" |

Correctness is always measured by **running the benchmark's unit tests** on the generated code (pass@1).

### Other experiments

- **E6, running the code.** Instead of asking the model to review itself, we ran each draft on the examples given in the task and sent the error back (up to two fixes). We also tried a quick format check with one re-ask. Hidden tests were used only for scoring.
- **E7, terse instructions.** Like E3, but each check is cut down to about five words.
- **E8, how many runs.** A and B repeated with three more seeds (five runs in total) to see how much results move between runs.
- **E9, is the review advice any good.** An LLM judge that could see the reference solution rated every E1 review that raised an issue: was it correct, and was it useful? 40 of them were rated again, and there is a blinded sheet for human raters.
- **E10, plan review on scientific tasks.** Tests the website's plan review on three scientific tasks with hand-computed hidden answers ([`sci_tasks/`](sci_tasks/)). On two models (Gemma 4 26B and E4B), the plan review did no better than the plain prompt (97% vs 97%, 47% vs 60%) at three to four times the tokens. Putting the researcher's check in the prompt did worse on both, and running it afterwards did best on both. Details are in [docs/results.md](../docs/results.md#e10-plan-review-on-scientific-tasks).

## Results

Small model: qwen2.5-coder 7B, run locally. Large model: Meta Muse Spark 1.2.

| Experiment | Small model | Large model |
|---|---|---|
| E1: workflows | A 54%, B 49%, C 43% (p = 0.001) | A 85%, B 82.5%, C 82.5% (n.s.) |
| E1: self-review | fixed 1, broke 14 | fixed 0, broke 3 |
| E1: cost of C vs A | 8× tokens, 3× time | 6.4× tokens, 6× time |
| E2: unrelated context | no change, 12–18× input tokens | no change, 2× price |
| E3/E7: prompt length | terse ≥ short ≥ long (n.s.) | terse ≥ short ≥ long (n.s.) |
| E4: relevant docs | no effect (46% vs 46%) | 84% → 88% (n.s.) |
| E5: fixing C | 43% → 52%, still below A | no effect |
| E6: running the code (D) | 57.5%, the best result | 86% vs 85% for A |
| E6: format check | C 43% → 50% | never triggered |
| E8: five runs | B clearly worse: 48% vs 59% for A (p < 0.001) | 40% of single runs rank A and B wrong or tie |
| E9: review advice | 7 of 480 reviews raised an issue; none were true and needed | 2% of 337 claims pointed at a real error |

n.s. = not significant. A few details that didn't fit in the table:

- On the small model, most of C's losses come from breaking the DS-1000 format, not from wrong logic.
- In E6, D fixed 4 wrong answers and broke none on the small model.
- In E8, the gap between A and B on a single run ranged from 3 to 22 points.
- In E9, the large model's 337 claims broke down as 28% wrong, 39% partly true, 31% true but not needed, and 2% real errors.
- The Muse runs cost about $23 in total (ledger in `results/muse_spend.csv`). C costs $3.25 per 100 tasks versus $0.56 for A.

## Recommendations: a one-page guide for researchers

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

Keep this check out of your first prompt, and make it cover the range: if a parameter can vary by orders of magnitude, check more than one scale (E10; see [docs/results.md](../docs/results.md#e10-plan-review-on-scientific-tasks)).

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

| Model | Runs through | Setup |
|---|---|---|
| `qwen2.5-coder:7b` (default) | [Ollama](https://ollama.com), locally | `ollama pull qwen2.5-coder:7b` (4.7 GB) |
| Meta `muse-spark-1.2` | Meta's API, `reasoning_effort=low` | `MUSE_*` settings in `.env` |
| Claude (optional) | Anthropic API | `ANTHROPIC_API_KEY` |
| Any OpenAI-compatible model (optional), e.g. Gemini | `--model compat:<model-id>` | `COMPAT_BASE_URL` and `COMPAT_API_KEY` in `.env` |

`.env` is git-ignored; never commit it. If a key is missing, `e10.py` asks for it without echoing it.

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
