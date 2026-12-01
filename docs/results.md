# Results

All numbers come from [`experiments/`](../experiments/): code in `src/`, per-task logs in `results/*.jsonl`, summaries in `results/summary_*.json`. Correctness is pass@1 on the benchmark's own unit tests, which are never shown to the model.

## Setup for E1–E9

- **Tasks.** 60 tasks for most experiments: 30 from HumanEval+ and 30 from DS-1000 (NumPy, SciPy, pandas). E4 uses 90 DS-1000 tasks. Tasks whose reference solution fails in our environment are dropped (393 of 414 kept).
- **Models.** qwen2.5-coder 7B run locally with Ollama, and Meta Muse Spark 1.2 through its API with low reasoning effort. Temperature 0.7.
- **Workflows.** A asks plainly (1 call). B adds a checklist of requirements, edge cases and example traces (1 call). C has A's answer reviewed separately for scientific validity, reliability, reproducibility and creativity, then rewritten by a synthesis step (6 calls).

## E1–E9

| | Question | Small model (7B) | Large model (Muse) |
|---|---|---|---|
| E1 | Which workflow is most correct, and at what cost? | A 54% · B 49% · C 43% (C vs A p = 0.001); C breaks DS-1000 format | A 85% · B 82.5% · C 82.5% (not significant) |
| E1 | What does self-review do? | Fixed 1, broke 14; 96% "No issues" | Fixed 0, broke 3; 71% "No issues" |
| E1 | Cost of C | 8× tokens, 3× time | 6.4× tokens, 6× time ($3.25 vs $0.56 per 100 tasks) |
| E2 | Does 4k tokens of unrelated code hurt? | No accuracy change, 12–18× input tokens | No change, 2× price |
| E3, E7 | Long, short or terse instructions? | Terse ≥ short ≥ long (not significant); long 2.8× time | Terse ≥ short ≥ long (not significant) |
| E4 | Does relevant documentation help? | No effect (46% = 46%) | 84% → 88% (not significant) |
| E5 | Can C be repaired cheaply? | 43% → 52% (p ≤ 0.007), not above A | No effect |
| E6 | Execution feedback (D): run on visible examples, send the error back, ≤ 2 rounds | **57.5%, best**; fixed 4, broke 0 (D vs C p < 0.001) | 86% vs A 85% |
| E6 | Automatic format check on C | 43% → 50% (p = 0.008) | Never triggered |
| E8 | How many runs are needed? | Single-run A–B gap 3–22 points; 5 runs: B worse (48% vs 59%, p < 0.001) | 40% of single-run A-vs-B comparisons rank wrongly or tie |
| E9 | Is C's advice correct and useful? | 7 of 480 reviews raise an issue; 98% "No issues" on failing drafts | 337 claims: 28% wrong, 39% partly true, 31% true but not needed, **2%** a real error; named the bug on 4 of 18 failing drafts, synthesis fixed 0 |

E9's judge was an LLM that saw the reference solution and the draft's test result. 40 items were re-rated with another seed (82.5% agreement), and a blinded human sheet covers 40 reviews ([`experiments/rating/`](../experiments/rating/)). Meta API spend for all Muse runs was about $23.

What the website takes from these results:

- Step 1 builds a plain prompt (E1, E2, E3, E7).
- Step 2 runs the format check in the browser (E6).
- Steps 3 and 4 log the researcher's own check and the exact error (E6). The large model's remaining bugs ran without error, so only a known-answer check found them.
- Self-review is not part of the main flow (E1, E9).

## E10: plan review on scientific tasks

E9 measured AI review of finished code. The website's six-lens review looks at the researcher's *plan* before any code exists, which E9 did not test. E10 asks whether that plan review catches scientific mistakes, and how it compares with the four steps.

**Tasks.** Three short scientific tasks whose mistakes run without error ([`experiments/sci_tasks/`](../experiments/sci_tasks/)):

| Task | Researcher's check catches | Researcher's check misses |
|---|---|---|
| Signed voltage–time area from irregular readings, in s or min | Fixed sampling step (3 vs 7 V·s) | Minutes not converted to seconds |
| Exponential decay with background, τ from ms to minutes | Log-linear fit that ignores the background | Default `curve_fit` start fails at ms and slow time scales |
| Mean kelvin per sample from a table with −999 markers, duplicates and mixed units | Averaging duplicates and −999 | Fahrenheit converted to Celsius, not kelvin |

Hidden cases (6–12 per task) are hand-computed or generated from planted parameters, and they are only used for scoring. `python e10.py --validate` confirms that every reference passes them, and that each plausible bug fails them.

**Workflows** (all at temperature 0.7, same seeds):

| | Model receives | Calls | Isolates |
|---|---|---|---|
| A | The brief: task, inputs, units, output, lab rules | 1 | baseline |
| P | The same brief → the website's six-lens plan review → code written with the review | 2 | the plan review (same information as A) |
| T | Brief plus the researcher's check, stated in the prompt | 1 | stating a check |
| TP | T's brief and check → plan review → code (the proposal's "verification first plus review") | 2 | the review on top of a check |
| D | T's answer → format check → run the researcher's check → exact error back, ≤ 2 rounds | 1–3 | running the check (guide steps 2–4) |
| AD | A's answer → the same loop as D; the check is shown only with an error (as in E6) | 1–3 | the check kept out of the prompt (added after the first run; see below) |

**Measures.** The primary outcome is whether the final code passes every hidden case, for each task and seed. Comparisons are paired by task and seed with an exact McNemar test. Secondary outcomes are the share of hidden cases passed, whether the final code passes the researcher's own check, calls, tokens and time. We also record whether a plan review names each scientific trap. That uses a keyword match, so read it as a rough count.

**Decision rule, fixed before any model run.** The website moves the plan review out of the experimental section only if two conditions hold on at least one model, with at least 10 seeds per task:

- P passes more task-runs than A, at p < 0.05.
- TP is not worse than T.

Otherwise the review stays optional and labelled, and the E10 result is reported on the site next to E9.

### Results: Gemma 4 26B

Run locally with Ollama: thinking off, temperature 0.7, 10 seeds × 3 tasks = 30 task runs per workflow. The log and summary are `experiments/results/E10__gemma4-26b.jsonl` and `summary_E10__gemma4-26b.json`.

| | All hidden cases pass | Hidden cases passed | Passes own check | Calls | Tokens |
|---|---|---|---|---|---|
| A plain | 97% (29/30) | 98% | 97% | 1.0 | 763 |
| P plan review | 97% (29/30) | 96% | 97% | 2.0 | 3070 |
| T check in prompt | 83% (25/30) | 98% | 100% | 1.0 | 962 |
| TP check + review | 97% (29/30) | 98% | 97% | 2.0 | 3300 |
| D T + run check | 83% (25/30) | 98% | 100% | 1.0 | 962 |
| AD A + run check | **100% (30/30)** | 100% | 100% | 1.03 | 837 |

`integrate` and `clean_temperatures` were solved by every workflow in every run. All differences come from `fit_decay` (A 9, P 9, T 5, TP 9, D 5, AD 10 of 10).

**Decision rule.** P vs A was 29 vs 29 (P alone 1, A alone 1, p = 1), so the first condition fails. TP vs T was 97% vs 83% (p = 0.22), so TP is not worse than T. The plan review therefore stays optional and labelled experimental on the website.

**What went wrong in T (exploratory, found after looking at the results).**

- **The pattern.** All five T failures were `fit_decay`'s `slow_decay` case (τ = 350 s). Each of those five answers set the starting τ to a constant 1.0 instead of estimating it from the data. No A, P or TP answer did that; 1.0 appears there only as a fallback after a data-based estimate.
- **The likely cause.** The researcher's check uses τ = 2 s over 0–10 s, which a starting τ of 1.0 handles. At τ = 350 s the fit stays at τ = 1.0. So stating one check in the prompt seems to let the model fit that example rather than the stated range ("milliseconds to minutes"). Five of ten T answers did this against none of ten A answers (Fisher exact p ≈ 0.03), but this comparison was not planned in advance.
- **Why D did not help.** Those T answers pass the check, so D never made a fix. This is the bug each task was built to contain: one that the researcher's check misses.
- **AD.** We added AD afterwards to test the guide's order: plain prompt, then run the check. It passed all 30 runs. Its one fix was a typo in an A answer (`np.isfines`), and its cost is close to A's. AD vs D was 5 vs 0 (p = 0.06), and AD vs T the same.

The other failures (one each in A, P and TP) were slips that stop the code from running: a misspelled function, a syntax error, an undefined name. Running any check catches these.

**The reviews.**

- **Valid JSON.** 37 of 60 plan reviews (62%) were valid JSON. Of the 23 that were not, 18 had stray fragments inserted between or inside items (such as `im`, `_` or `le`), and 5 used LaTeX with backslashes (such as `$\Delta t$`), which JSON does not allow. The website parses reviews more strictly than E10, so with this model about four in ten reviews could not be shown there.
- **Naming the traps (keyword proxy).**
  - Traps the brief does not state: uneven sampling 3/20, minute conversion 3/20, real negative temperatures 1/20, Fahrenheit to kelvin 7/20.
  - `fit_decay` background and starting values: 20/20, but the brief states both (a background B, and τ from milliseconds to minutes), so these show repetition rather than discovery.
  - One manually checked review raised plausible but irrelevant issues (Nyquist sampling, floating-point summation, timestamp jitter). A human spot check of about 10 reviews against the keyword counts is still to do.

**What changed on the website.** The step 1 prompt no longer includes the researcher's check; the check is run in step 3, and the fix prompt shows it together with the error. Guide step 3 now says to keep the check out of the first prompt and to cover more than one scale.

**Next run: hypothesis stated before running (30 November 2026).** The T finding above was exploratory. On a second model, with the same tasks, seeds and settings, we expect:

- on `fit_decay`, T and D pass fewer runs than A and AD;
- the misses come from fixed starting values that suit the stated check.

If the second model shows no such difference, the website change to the step 1 prompt still matches the guide and E6, but this experiment would no longer support it. Then we report that.

    cd experiments/src
    python e10.py --model <second model> --seeds 0 1 2 3 4 5 6 7 8 9
    python e10.py --analyse --model <second model>

## Limits

Benchmark tasks are short and well specified, while lab code is longer and rarely has tests. E10's three tasks are a pilot, so report its results by task and by run. Only two models were tested in E1–E9, and the large one used low reasoning effort. The researcher pilot with 4–6 volunteers in the proposal has not been run.
