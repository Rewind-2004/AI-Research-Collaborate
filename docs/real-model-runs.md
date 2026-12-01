# Real-model runs of the website

These are end-to-end runs of Research Compass with a real model, as a user would run it: a script
drives the page in headless Chrome, connects it to a local model, fills in the Assistant form and
waits for the result. They complement the automated tests (`npm test`, `tests/browser_*.py`),
which use a scripted model and check the workflow's rules, not how a real model behaves.

Each run is saved in full under [`runs/`](runs/): the verdict, every step, the final code, and
every prompt and reply (the same content as "How this was made" on the result page).

## How the runs are made

- **Model:** `gemma4:26b` in Ollama on the tester's computer, "Turn off thinking" on (the default).
- **Driver:** [`tools/real_model_run.py`](../tools/real_model_run.py) with Playwright 1.55 and
  headless Chrome. Answers to ask-first questions keep the suggested default, like a user who
  clicks Continue without reading.
- **Site:** "live" means the published site; "local" means the branch under test served on
  127.0.0.1 (the script relays the requests to Ollama). The asset version shows which code ran.
- **Independent check:** after each run, the final code was executed outside the site and
  compared with values worked out by hand.

```
python tools/real_model_run.py out.json standard docs/runs/2026-12-01/case-check-range.json
```

## Summary (1 December 2026)

| Mode | Runs | Outcome | Problems found | Fixed in |
|---|---|---|---|---|
| Write code (Deep) | 3 | All correct, every check passed | None | — |
| Check my code | 9 | The bug was always found and the final formula always right | Correct tests removed as "wrong"; a fix snapped results to 0; a broken `with check_raises` test; a wrong relation test left failing | #22, #23 |
| Improve my code | 4 | After the fix, both examples come out right: a change in behaviour is caught and heavy memory use is flagged | Malformed inputs counted as "same"; timing at the wrong size; memory use not reported | #25 |
| Explore an idea | 0 | Not tested yet | | |
| Project map, literature map (#17) | 0 | Not tested yet | | |

## Write code: inverse-variance weighted mean (Deep)

Input: "Inverse-variance weighted mean of measurements with uncertainties. Inputs: values and their
standard deviations sigmas. Return the weighted mean and its standard error." Known answer:
values [10, 12] with sigmas [1, 2] give mean 10.4 and standard error 0.894.
([case](runs/2026-12-01/case-write-wmean.json))

| Run | Site (version) | Time | Checks | Two versions agree | Fixes | Planted mistakes caught | `round(` in code |
|---|---|---|---|---|---|---|---|
| [1](runs/2026-12-01/write-deep-wmean-1.json) | live (`d010e90ab7`, after #20) | 2.2 min | 6/6 | 6 of 6 | 0 | 12/16 | no |
| [2](runs/2026-12-01/write-deep-wmean-2.json) | live (`d010e90ab7`) | 2.5 min | 7/7 | 7 of 7 | 0 | 12/16 | no |
| [3](runs/2026-12-01/write-deep-wmean-3.json) | live (`d010e90ab7`) | 2.3 min | 7/7 | 7 of 7 | 0 | 12/16 | no |

Independent check of all three final versions: 10.4 and 0.894427 on the known case; the same
results as a reference implementation (relative 1e-12) on five more cases, including negative
values, a single value and values near 1e6; `ValueError` for unequal lengths, empty input and
sigma = 0.

Notes: no `np.round` any more (the reason for #20). The model's tests were valid in all three
runs, so the "Repair the tests" path from #20 was not exercised; it is covered by
`tests/engine.test.cjs`. Four of the 16 planted mistakes survived in every run.

## Check my code: two planted bugs (Standard)

- **weighted_mean** ([case](runs/2026-12-01/case-check-wmean.json)): weights `1/s` instead of
  `1/s**2`. The buggy code gives 10.667 / 0.816; the right answer is 10.4 / 0.894.
- **projectile_range** ([case](runs/2026-12-01/case-check-range.json)): `math.sin(2 * angle_deg)`
  without converting degrees to radians. At 10 m/s and 45 degrees the buggy code gives 9.11 m;
  the right answer is 10.19 m.

| Run | Site (version) | Example | Ask-first default | Original code | Final checks | Tests removed | Fixes (rejected) | Planted mistakes caught |
|---|---|---|---|---|---|---|---|---|
| [1](runs/2026-12-01/check-wmean-1-before.json) | live (`d010e90ab7`, before #22) | weighted_mean | **1/sigma (the bug)** | failed 5 of 8 | 5/6 | **2, both correct** | 1 | 8/8 |
| [1](runs/2026-12-01/check-range-1-before.json) | live (`d010e90ab7`) | projectile_range | none asked | failed 7 of 8 | 7/7 | **1, correct (symmetry)** | 2, **one snaps to 0** | 9/10 |
| [2](runs/2026-12-01/check-wmean-2-pr22-draft.json) | local (`9d04114795`, first #22 commit) | weighted_mean | 1/sigma^2 | failed 5 of 7 | 6/6 | 1 (the test itself crashed) | 1 | 9/10 |
| [2](runs/2026-12-01/check-range-2-pr22-draft.json) | local (`3698fb3458`) | projectile_range | none asked | failed 6 of 8 | 7/8 | 0 | 1 (1) | 6/7 |
| [3](runs/2026-12-01/check-wmean-3-pr22.json) | local (`c3a31c0e9e`, #22 as merged) | weighted_mean | 1/sigma^2 | failed 6 of 8 | 8/8 | 0 | 1 | 10/10 |
| [3](runs/2026-12-01/check-range-3-pr22.json) | local (`c3a31c0e9e`) | projectile_range | degrees are converted | failed 5 of 8 | 7/7 | 1 (exact 0, settled by Python) | 1 | 7/7 |
| [4](runs/2026-12-01/check-wmean-4-live-after-pr22.json) | live (`c3a31c0e9e`, after #22) | weighted_mean | 1/sigma^2 | failed 5 of 8 | 8/8 | 0 | 1 | 10/10 |
| [4](runs/2026-12-01/check-range-4-live-after-pr22.json) | live (`c3a31c0e9e`) | projectile_range | angles in degrees | failed 5 of 7 | 5/6 | 1 (exact 0, settled by Python) | 1 (1) | 7/7 |
| [5](runs/2026-12-01/check-range-5-pr23.json) | local (`1418ddf9b5`, #23) | projectile_range | none asked | failed 6 of 9 | 8/8 | 1 (exact 0, settled by Python) | 1 | 7/7 |

Independent check of every final version: weighted_mean gives 10.4 / 0.894427; projectile_range
gives 10.1937 m at 10 m/s and 45 degrees, equal ranges at 30 and 60 degrees, and 1.019e-15 m at
1e-7 m/s (no snapping to 0), except run 1, whose fix returned 0 there.

### What went wrong, and what changed

1. **Ask-first offered the bug as the default** (run 1, weighted_mean). Asked to describe what the
   code *should* do, the model saw `1/s` in the code and asked "1/sigma or 1/sigma^2?" with 1/sigma
   preselected, although the request says *inverse-variance*. The checker then followed that answer
   and removed two correct tests. **#22:** the planner is told not to ask what the request settles
   and not to take defaults from the code under check; the checker sees the known answer and ranks
   it above answers to questions; and tests removed as wrong are re-run on the final code and put
   back if they pass. From run 2 on, the default was 1/sigma^2 every time.
2. **A symmetry test was called wrong** (run 1, projectile_range). `check_close(range_30, range_60)`
   failed as "got -77.68, expected 147.96", but 147.96 also came from the code; the checker
   "recomputed" it, and Python seemed to confirm. **#22:** values returned by the code are
   recognised, and such failures read "two results of the code that should agree differ: X vs Y".
   From run 2 on, the symmetry test was kept and passed.
3. **A fix snapped a result to 0** (run 1, projectile_range). A test demanded exactly 0 at 90
   degrees; the correct code gives 4.99e-15 (sin(pi) in floating point), and the fixer added
   `if math.isclose(r, 0.0, abs_tol=1e-14): return 0.0`, which turns a true 1e-15 into 0. **#22:**
   fixes that newly round or snap results are not used; near-zero failures go back to the checker,
   and when the checker's own formula evaluated in Python gives the code's tiny number, the test is
   ruled too strict. In run 2 the fixer declined to add a patch (that round was rejected); from run
   3 on, Python settled it.
4. **`with check_raises(ValueError, f, x): pass` crashed** (run 2, weighted_mean), so that test
   was dropped. **#22:** `check_raises` also works as a context manager.
5. **A relation test with the ratio upside down was left failing** (run 4, projectile_range):
   `check_close(r_earth * (g_alt / g_std), r_moon)` instead of `g_std / g_alt`. It was judged once,
   while the code was still wrong, and stayed as a failure on correct code (5/6). **#23:** a relation
   test that still fails after the code changed is judged once more, with the new numbers. The
   model did not write such a test again in run 5, so the new path is covered by unit tests.

Still open: the planner sometimes asks a question the request already answers (for example
whether degrees should be converted), but the default it offers is now right, so results are not
affected.

## Improve my code: two rewrites (Standard)

- **count_close_pairs** ([case](runs/2026-12-01/case-improve-pairs.json)): a double loop over
  all pairs of 2-D points; goal "Make it fast enough for 5000 points", results must be exactly
  equal. The original takes 2.1 s for 5000 points in CPython.
- **normalize** ([case](runs/2026-12-01/case-improve-normalize.json)): divide every value by the
  largest; goal "Vectorize it with numpy", default tolerance (1e-9). The original raises
  `ZeroDivisionError` for all-zero input and `ValueError` for an empty list.

| Run | Site (version) | Example | Verdict | Inputs really compared | Timed on | Speed | Peak memory (original → new) | Planted mistakes caught |
|---|---|---|---|---|---|---|---|---|
| [1](runs/2026-12-01/improve-pairs-1-before.json) | live (`1418ddf9b5`, after #23) | count_close_pairs | Same on all 22 inputs | 22 | **3500 points** | 6.2× faster | not measured (1 GB at 5000 points when run by hand) | 10/10 |
| [1](runs/2026-12-01/improve-normalize-1-before.json) | live (`1418ddf9b5`) | normalize | **Same on all 17 inputs** | **2** (15 could not call the function) | 1,000,000 values | 1.2× slower | not measured | **1/1** |
| [2](runs/2026-12-01/improve-pairs-2-fix.json) | local (`e8a8e3dcc8`, #25) | count_close_pairs | Same on all 18 inputs; **memory warning** | 18 | **5000 points** | 2.7× faster (noise 63%) | **1 MB → 1.0 GB** | 10/10 |
| [2](runs/2026-12-01/improve-normalize-2-fix.json) | local (`e8a8e3dcc8`) | normalize | **Different on 1 of 19: all zeros** | 19 | 2,000,000 values | no clear difference | 49 MB → 81 MB | not measured (results differ) |

Independent check: both count_close_pairs rewrites give the original's count exactly (93,608 pairs
for 5000 random points in a 1000 × 1000 square with cutoff 50); their peak memory, measured by hand,
is 490 MB at 3500 points, 1 GB at 5000 and 4 GB at 10,000. Both normalize rewrites return a list,
like the original, and return `[nan, nan, nan]` for all-zero input where the original raises.

### What went wrong, and what changed (#25)

1. **Malformed inputs were counted as "same"** (run 1, normalize). The input writer wrote
   `{"args": [1, 2, 3, 4, 5]}`, which calls `normalize(1, 2, 3, 4, 5)`. For 15 of the 17 inputs both
   versions raised the same `TypeError` before running a line, and the page reported "Same results
   on all 17 inputs" and "caught 1 of 1 planted mistakes". The one real change, `ZeroDivisionError`
   becoming `nan` for all-zero input, went unnoticed. **Now:** an input that neither version can
   even be called with is marked as not compared and never counts as the same; such inputs go back
   to the input writer once with Python's error (for example `normalize() takes 1 positional
   argument but 3 were given`); the prompt shows how to pass a single list. In run 2 the inputs
   were right first time and the all-zero difference was reported.
2. **Timing at the wrong size, and no word about memory** (run 1, count_close_pairs). The input
   writer chose 3500 points for timing although the goal says 5000, and the rewrite builds an
   n × n distance matrix: about 1 GB at 5000 points, in a browser that gives Pyodide a few GB at
   most. **Now:** timing uses the size the goal names, the speed table shows the peak memory of one
   call of each version, and a rewrite that needs over 200 MB and more than twice the original's
   memory gets a warning and an "attention" verdict. In run 2 timing used 5000 points and the
   warning appeared.

Note: the 6.2× and 2.7× speed-ups are not comparable: run 1 was timed on 3500 points, run 2 on
5000 points, where the 1 GB matrix makes the rewrite slower in the browser (and the timing noisy).

## Not tested yet

- **Explore an idea:** radon-220 half-life with a Geiger counter (undergraduate physics); a
  polynomial-time travelling salesman algorithm by reinforcement learning (should warn: P vs NP);
  early ageing of lithium batteries from public charging curves (mathematics master's student).
- **Project tab:** the project map and the literature map from #17.
