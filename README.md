# Research Compass: AI coding for researchers

**Website: https://rewind-2004.github.io/AI-Research-Collaborate/**

AI tools let scientists write analysis code quickly, but code that runs without an error can still give a plausible wrong number. This repository combines a website that writes and checks research code for you with the controlled experiments behind its design.

- **The website** (repository root) is an app with tabs. Connect a model in the **API** tab (OpenAI, Anthropic, Gemini, any OpenAI-compatible service, or Ollama on your computer). In the **Assistant** tab, describe the code you need, paste code to check or to speed up, or describe a research idea. The assistant asks about anything unclear first, writes the code, writes tests separately without seeing the code (holding some back from the fixer), runs both in your browser with Pyodide, removes tests that expect the wrong value, fixes what fails, confirms review findings with failing tests, and measures how strong the tests are by planting mistakes. To improve working code, your original is the reference: the rewrite must give the same results on edge-case inputs, and both are timed. For ideas it searches OpenAlex and judges novelty, prior knowledge, feasibility, the kind of contribution and the skills needed from the papers it found, with a comparison table and a chart of the papers by year and citations. The Project tab draws a map of your project (imports, calls and data files, parsed in the browser) and highlights what each task read. How it works: [docs/methods.md](docs/methods.md).
- **The experiments** ([`experiments/`](experiments/)) compare prompting workflows on runnable coding tasks with local and API models. E1–E10 are complete; their results set the assistant's rules.

## The four steps

These steps held up in nine controlled experiments. The full guide, with examples and evidence, is in [docs/guide.md](docs/guide.md).

1. **Ask plainly.** State the exact inputs, the output and the format you need. Extra instructions, checklists and reviewer roles added cost without adding accuracy.
2. **Check the format automatically.** Valid Python, the requested function, no overwritten inputs. Re-ask once if the check fails.
3. **Run it on one check you trust.** A hand calculation, synthetic data with a planted answer, or an invariant. This was the only practice that caught plausible wrong answers. Keep the check out of the first prompt: in E10, stating it there led the model to fit that one example.
4. **Fix with the exact error.** Paste the message, not a summary. After two failed fixes, read the code yourself.

Two don'ts: don't ask the model to review its own code (in E9, 2% of a large model's 337 complaints pointed at a real bug), and don't compare prompts or models on one run (the same prompt moved 3–22 points between runs).

## Try the website

Visit https://rewind-2004.github.io/AI-Research-Collaborate/, or run `python -m http.server 8000` in this directory and visit `localhost:8000` (Python needs a web server, not a `file://` page). Without a model you can open two examples on the Assistant tab; their model replies are scripted, but the code and tests were really run.

| Tab | What it is for |
|---|---|
| Assistant | One input: write code, check your code, improve your code (same results, faster or clearer), or explore an idea. The result comes first; every prompt and reply is under "How this was made". |
| Project | A short project brief and, optionally, your project folder. An interactive map shows which files use which; the assistant reads it, picks the files a task needs, and brings their dependencies along. |
| API | Choose a provider and model, enter a key (kept in page memory only), test the connection. Instructions for Ollama. |
| Guide | What each step does and the evidence for it, and the four steps to follow by hand. |
| Evidence | E1–E10 results and the published methods the assistant builds on. |
| Manual | The copy-paste workbench for any AI chat, no key needed. |

### Data and deployment

The site is static and runs on any static host, including GitHub Pages. It has no server: model requests go directly from the browser to the provider you choose, literature searches go to OpenAlex or Crossref, and Python runs in a Web Worker in the page (Pyodide, loaded from jsDelivr). The key stays in page memory. The project brief and Manual-tab projects are saved in this browser's local storage; project files are kept in memory only. A local Ollama needs `OLLAMA_ORIGINS` set to the site's address (the API tab shows the command).

## Repository layout

```
index.html, app.js, style.css   website shell: tabs, API, project, assistant, results
engine/                         the assistant: prompts.js (every prompt), pipeline.js (write/check),
                                ideas.js (literature), context.js (project map), llm.js (providers),
                                runner.js + runner-worker.js + harness.py (Python in the browser)
workbench.js, checks.js, ai.js, review-ui.js, script.js   Manual tab (copy-paste workbench)
tests/                          Node tests (engine with real Pyodide) and Playwright browser tests
tools/make-examples.cjs         builds engine/examples.js, the two built-in examples
benchmarks/time-series-integration/   public worked example with an independent evaluator
experiments/                    E1-E10: code, data, per-task results, rating sheet
  src/e10.py, src/sci_tasks.py  E10 harness and task definitions
  sci_tasks/                    E10 scientific tasks with hidden hand-computed cases
docs/methods.md                 how the assistant works, step by step, with sources
docs/guide.md                   one-page guide for researchers
docs/results.md                 results of E1-E9 and the E10 design
docs/proposal.md                course proposal and evaluation plan
```

## Checks

Run from the repository root. The same checks run in CI on every push and pull request.

    npm ci && npm test                                    # website and engine (real Python via Pyodide)
    npm run version-assets                                # after changing any CSS/JS: refreshes the ?v= cache tags
    python tests/browser_smoke.py && python tests/browser_app.py   # Chromium, needs Playwright
    python benchmarks/time-series-integration/check.py    # worked example against its fixtures
    python -m unittest discover -s benchmarks/time-series-integration
    python -m unittest discover -s experiments/tests      # E10 tasks and harness, no model needed
    python tests/browser_smoke.py                         # needs: pip install playwright && playwright install chromium

## Running the experiments

See [experiments/README.md](experiments/README.md) for E1–E9. E10 needs no extra data:

    cd experiments/src
    python e10.py --validate                          # every task is sound (no model)
    python e10.py                                     # local qwen2.5-coder:7b via Ollama
    python e10.py --model muse-spark-1.2 --workers 8  # Meta Muse, settings in experiments/.env
    python e10.py --model compat:<model-id>          # any OpenAI-compatible URL, e.g. Gemini
                                                      # (COMPAT_BASE_URL, COMPAT_API_KEY in experiments/.env)
    python e10.py --analyse --model muse-spark-1.2    # table and results/summary_E10__muse-spark-1.2.json

Keep API keys in `experiments/.env` (git-ignored) or the environment; never commit them.

## Team

The website and the worked example started in Rewind-2004/research-compass. The experiment suite (E1–E9) started in chainerprince/ai-research-best-practices. Both commit histories are preserved here.
