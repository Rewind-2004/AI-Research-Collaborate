# How the assistant checks AI-written code

The website's Assistant tab turns a plain-language request into code that has been run against
tests in the browser. This page explains each step, what it may see, and where the practice comes
from. The code is in [`engine/`](../engine/); every prompt is in
[`engine/prompts.js`](../engine/prompts.js).

## The three modes

| Mode | Input | Output |
|---|---|---|
| Write code | What the code should do, optionally a case with a known answer | Code, the checks it passed, confirmed review findings, test strength, what to confirm |
| Check my code | Your code, what it should do, optionally a known case | What went wrong, a suggested fix with a diff, the same checks |
| Improve my code | Working code and what should change (faster, clearer) | A rewrite that gives the same results as the original on every test input, its speed-up, and test strength |
| Explore an idea | An idea or question, optionally your background | Has it been done, prior knowledge, feasibility, closest papers, first steps |

## Write code and Check my code

| Step | What it does | What it may see | Why |
|---|---|---|---|
| 1. Read the project | Builds a map of the project folder (file names, sizes, Python signatures, the first rows of data files) and a graph of which files use which: imports and resolved calls ("seen in the code"), calls matched only by name and data files named in string literals ("guessed"), all parsed by Python's `ast` in the page, with no model. The model picks up to six files; files they depend on (seen links, plus the data files they name) are added. Only those are read; data files are never sent whole. The Project tab draws the graph and highlights the files the last task read and the files that use them. | Task, project brief, file map with each file's links | Repository maps ([Aider](https://aider.chat/docs/repomap.html)); a parsed code graph with provenance on every link ([Graphify](https://github.com/Graphify-Labs/graphify)). Pasting unrelated code did not help and doubled cost (E2). |
| 2. Plan the function | Name, signature, inputs with units, return value, assumptions. | Task, chosen files | Problem reflection before coding ([AlphaCodium](https://arxiv.org/abs/2401.08500)); surfaces misunderstandings early. |
| 2b. Ask first | Up to three questions whose answer would change the result, each with a suggested default already selected. Accepting the defaults costs no request; a changed answer triggers one re-plan, and every later step sees the answers. Can be switched off. | The planner's questions | Misalignment is the most common failure, so interview before building ([mattpocock/skills](https://github.com/mattpocock/skills)). |
| 3. Write the code | Plain prompt, then the format check; one re-ask if the format is broken. | Task, plan, chosen files. **Not** the known case, **not** the tests. | Plain prompts were best or tied (E1, E3, E7). Seeing one check made models tune code to it: 9 of 20 answers (E10). Format check: E6. |
| 4. Write tests | 5–8 tests named by kind: `known` (your case), `hand` (worked by hand), `scale`, `property`, `edge`. Unclear behaviour becomes an "open question", not a guess. About a quarter of the AI tests (at most 3, scale and property first, never your case) are **held out** from the fixer. | Task, plan, known case, data headers. **Not** the code. | AI-generated tests and iterating on them ([AlphaCodium](https://arxiv.org/abs/2401.08500), [CodeT](https://arxiv.org/abs/2207.10397)). Hold-outs: [fast-anything](https://github.com/EL4CTEO/fast-anything) hides every fifth recorded call so a port cannot special-case what it saw. |
| 5. Run | Pyodide (Python in WebAssembly) in a Web Worker. Each test runs separately with a 10 s limit; failures are re-run once to catch flaky tests. Outcomes: pass, fail (wrong value), error (the code crashed), broken (the test itself is broken; removed). | Code, tests, project files | Execution is the evidence; nothing is trusted on the model's word. |
| 6. Check failing tests | A checker recomputes each failing AI test's expected value from the request. It also writes that calculation as one Python expression, which the page evaluates exactly: if the result matches what the code returned and not what the test expected, the test is removed, whatever the checker said in words (and the reverse keeps a right test). In Deep mode the checker is told when both independently written versions gave exactly the same result. Wrong tests are removed and shown to you; unclear ones are left for you. Your own case is always trusted. | Task, plan, the failing tests and results. **Not** the code. | A failing test alone cannot tell a bug from a wrong expectation ([TestGen-LLM](https://arxiv.org/abs/2402.09171)). Without this, a fix bends correct code toward a wrong test. Language models make arithmetic slips that a calculator does not ([PAL](https://arxiv.org/abs/2211.10435), [Program of Thoughts](https://arxiv.org/abs/2211.12588)): in our first run with gemma4:26b the checker recomputed 1,000,000 °F as 555,593.15 K instead of 555,810.93 K and blamed correct code. Two versions agreeing is evidence, not proof: independently written programs share mistakes more often than chance ([Knight & Leveson 1986](https://doi.org/10.1109/TSE.1986.6312924)). |
| 7. Fix | The fixer gets the exact failing results; for a held-out check it is told only the category (for example "behaviour at very different scales"). A fix is kept only if it passes everything the previous version passed. If a fix breaks an AI test that only passed on the old code, that test goes to the checker first. At most 2 rounds (Standard) or 3 (Deep), then it stops and tells you. | Task, plan, current code, failing tests and results | Exact-error feedback: E6, E10, [Self-Debugging](https://arxiv.org/abs/2304.05128). Round cap: [code review at Anthropic](https://claude.dev/blog/solving-code-review-at-anthropic/). |
| 8. Review | Reviewers must attach a test to every finding. The page runs each test: a finding counts as confirmed only if its test fails. Confirmed findings go to the checker, then to a fix if rounds remain. Style, naming and performance findings are dropped; the rest are tagged important or minor. Unconfirmed findings are folded away. | Task, plan, code with line numbers, names of passing checks | Self-review alone was mostly wrong (E9: 2% of 337 complaints were real bugs). Verify before reporting, filter categories, tag severity ([Anthropic](https://claude.dev/blog/solving-code-review-at-anthropic/)). |
| 9. Test strength | Plants one small mistake at a time in the final code (operator, comparison and constant changes, a removed `raise`) and runs the passing checks on each; a mistake that loops forever is stopped by a deadline. Reports caught/total and lists the ones the checks miss. Fewer than half of at least four caught makes the result "needs your decision". | Final code, passing tests | Mutation testing; a test is trusted only once it has been seen to fail ([Superpowers](https://github.com/obra/superpowers)). |

**Thoroughness.** Quick skips steps 6 and 8, allows one fix and plants 6 mistakes (Standard 10, Deep 16). Standard is the default. Deep also
writes a second, independent version and keeps the one that passes more tests (CodeT-style), runs
two reviewers with different focus (science and units; numerics and data handling), and allows
three fixes.

**Status.** "Passed" means every remaining check passed, no confirmed finding is open and no test
was left unclear. Anything else is "needs your decision", and the page lists exactly what.

## Improve my code

| Step | What it does | What it may see |
|---|---|---|
| Find the function | Picks the function to keep the same and its exact signature. | Your code |
| Write inputs | 12–25 inputs plus one large input for timing: typical values, empty, single, zero, negative, NaN, inf, -0.0, repeated, unsorted, tiny and huge magnitudes, seeded random. **No expected values**: your original computes them. | Your code, the goal, data headers |
| Rewrite | Same name, signature and results, including errors raised and edge cases. | Your code, the goal, chosen project files. **Not** the inputs. |
| Compare | Runs both versions on every input (each separately, with a time limit): results within the chosen tolerance, the same error type when the original raises, and the same effect on the inputs (catches in-place modification). Notes when the return type changes (for example a NumPy array instead of a list). | Both versions, the inputs |
| Fix | Up to 2 rounds (Standard). The fixer sees the differing inputs, except every fifth input, which it knows only by its label. A fix is kept only if no input that matched starts to differ. | Original, current rewrite, visible differences |
| Speed | Times the two versions alternately on the large input (original, new, original, new, original; each a median of repeated calls). The spread of the three original runs is the noise. Faster or slower is claimed only beyond 1.5× that noise, and never for less than 15%. If speed was the goal and the rewrite is not faster, the result says to keep the original. | Both versions |
| Test strength | Planted mistakes in the rewrite; caught if any input gives a different result. | Rewrite, inputs |

The same results on these inputs show the rewrite behaves like the original on them, not on every possible input; the page says so. Timings are made in the browser with Pyodide.

## Explore an idea

1. The model restates the idea and writes three search queries, and says whether it depends on a
   well-known open problem.
2. The page searches [OpenAlex](https://openalex.org) (falls back to Crossref) and records the hit
   count for each query.
3. The model judges novelty, prior knowledge and feasibility **using only the papers found**,
   cited by id. It must say plainly if the idea depends on a problem that has resisted solution for
   decades, and suggest a tractable version. It also names the kind of contribution (higher, faster,
   stronger, cheaper, broader), compares the skills the idea needs with the researcher's stated
   background, and fills a comparison table of up to five closest papers (method, data, finding,
   limitation) from their abstracts, with a row for the idea itself
   ([Supervisor-Skills](https://github.com/HKUSTDial/Supervisor-Skills/blob/main/README.en.md)).
   Rows for papers not in the results are removed like any other invented reference.
4. The page removes any reference to a paper that was not in the results. Titles and links are
   always taken from the search results, never from the model's text.
5. A chart places each paper by year and citations (log scale), draws a line where one paper's
   reference list (from OpenAlex) contains another, highlights the closest papers and shows the
   idea at the present year. It is drawn as plain SVG in the page.

## Privacy and safety

- There is no server. Requests go from the browser to the chosen provider, or to Ollama on the
  user's computer. The API key lives in page memory only.
- Code runs in a Web Worker inside the page, not on any server. A hung test is stopped by ending
  the worker.
- Model output is inserted as text, never as HTML. The page's Content Security Policy allows
  scripts only from the site itself; the worker loads Pyodide from jsDelivr.

## Tests

- `tests/engine.test.cjs`: the workflow with a scripted model and the real Python runner in Node.
  It checks the independence rules (which step sees what), that wrong tests are removed rather
  than "fixed" into the code, that a fix cannot break a passing check, that a wrong test cannot
  veto a correct fix, that review findings count only when their test fails, that held-out tests and
  inputs never reach the fixer, that weak checks are flagged, the ask-first paths (defaults, changed
  answers, switched off), and the improve flow including in-place changes, error types and speed.
- `tests/browser_app.py`: the whole app in Chromium with a scripted provider and real Pyodide.
- `tools/make-examples.cjs` builds the three examples shown before a model is connected: scripted
  model replies, real test runs.

## Limits

- The workflow's rules are tested; its benefit with real models on real lab code is not yet
  measured. The natural next experiment (E11) is to run Standard against the plain prompt on the
  E10 tasks with the hidden cases.
- AI-written tests and the checker can both be wrong. The page shows every removed test with the
  checker's arithmetic (and the Python result, when there is one) so you can disagree. Python
  settles the arithmetic, not the formula: if the checker writes the wrong formula, the verdict is
  still wrong.
- Small local models write tests in pytest style or with bare `assert` even when asked for the
  helpers. The runner accepts `pytest.raises`, `pytest.approx` and `pytest.mark`, reports the two
  sides of a failing bare `assert` (`got X, expected Y`), and repairs a test that misspells the
  function's name when Python suggests the right one.
- A test that compares floats with `==` (or `check_equal`) passes when the two values differ only
  by floating-point rounding (relative 1e-12, so 3.0000000000000004 equals 3.0); the result notes
  it. A different container type (list vs tuple) or a tiny value against zero still fails. The
  fixer is told never to round results to pass a check: in one run it added
  `np.round(x, 15)`, which would turn values below 1e-15 into zero.
- The test file is checked for syntax before the code is imported, and the packages a run needs
  are found in each source separately. In one Deep run a syntax error in the AI tests made the
  package scan see nothing, numpy was not loaded, and correct code was reported as "could not
  run". A test file that does not load is repaired once; if it still does not load, the run stops
  without changing the code.
- Packages that Pyodide does not ship cannot be imported in the browser.
- Feasibility judgements are opinions grounded in a small literature sample, not a full review.
