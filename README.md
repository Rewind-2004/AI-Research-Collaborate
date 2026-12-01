# Research Compass: AI coding for researchers

**Website: https://rewind-2004.github.io/AI-Research-Collaborate/**

AI tools let scientists write analysis code quickly, but code that runs without an error can still give a plausible wrong number. This repository combines a website for researchers with the controlled experiments behind its advice.

- **The website** (repository root) leads with a concrete failure, presents a four-step guide, and gives a workbench for following the steps on your own task. It is a static page that runs in the browser.
- **The experiments** ([`experiments/`](experiments/)) compare prompting workflows on runnable coding tasks with a small local model and a large API model. E1–E9 are complete. E10 tests the website's plan review on scientific tasks.

## The four steps

These steps held up in nine controlled experiments. The full guide, with examples and evidence, is in [docs/guide.md](docs/guide.md).

1. **Ask plainly.** State the exact inputs, the output and the format you need. Extra instructions, checklists and reviewer roles added cost without adding accuracy.
2. **Check the format automatically.** Valid Python, the requested function, no overwritten inputs. Re-ask once if the check fails.
3. **Run it on one check you trust.** A hand calculation, synthetic data with a planted answer, or an invariant. This was the only practice that caught plausible wrong answers. Keep the check out of the first prompt: in E10, stating it there led the model to fit that one example.
4. **Fix with the exact error.** Paste the message, not a summary. After two failed fixes, read the code yourself.

Two don'ts: don't ask the model to review its own code (in E9, 2% of a large model's 337 complaints pointed at a real bug), and don't compare prompts or models on one run (the same prompt moved 3–22 points between runs).

## Try the website

Visit https://rewind-2004.github.io/AI-Research-Collaborate/, or open `index.html` locally, or run `python -m http.server 8000` in this directory and visit `localhost:8000`. The first visit loads a worked example with synthetic data. The two branches show a fixed-step assumption giving 3 V·s and the actual timestamps giving 7 V·s.

| Step | In the workbench |
|---|---|
| 1 | Fill in the task, your independent check and acceptance criteria. Copy the plain prompt (it leaves your check out) into the assistant you already use. |
| 2 | Paste the reply. The in-browser format check ([`checks.js`](checks.js), a port of [`format_check.py`](experiments/src/format_check.py)) turns a problem into a re-ask prompt. |
| 3 | Run your check yourself and record the outcome and the exact output on the research map. |
| 4 | Select a failed result to get a fix prompt with its exact output. Download the branch as Markdown for a labmate. |

The optional plan review and next-step suggestions call a model with your own key (OpenAI, Anthropic, or any OpenAI-compatible HTTPS endpoint). The plan review is labelled experimental until E10 reports.

### Data and deployment

The page runs on any static host, including GitHub Pages; serve the repository root. It sends a request only when you run an optional AI action, and it sends that request directly to the selected provider. The key stays in page memory, and changing the provider or the custom URL clears it. Projects, results and maps are saved in this browser's local storage. A custom campus gateway must support browser CORS, bearer authentication and the OpenAI chat completions format. An institution-funded shared key belongs behind an authenticated institutional service.

## Repository layout

```
index.html, *.js, style.css     website (workbench.js = data model, checks.js = steps 2 and 4,
                                ai.js + review-ui.js = optional AI features, script.js = page)
tests/                          Node unit tests and a Playwright browser test for the website
benchmarks/time-series-integration/   public worked example with an independent evaluator
experiments/                    E1-E10: code, data, per-task results, rating sheet
  src/e10.py, src/sci_tasks.py  E10 harness and task definitions
  sci_tasks/                    E10 scientific tasks with hidden hand-computed cases
docs/guide.md                   one-page guide for researchers
docs/results.md                 results of E1-E9 and the E10 design
docs/proposal.md                course proposal and evaluation plan
```

## Checks

Run from the repository root. The same checks run in CI on every push and pull request.

    npm test                                              # website logic and checks.js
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
