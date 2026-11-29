# Research Compass

Research Compass helps scientists turn an AI-assisted coding task into a change they can verify and hand off to a labmate. It runs as a static website and works with the coding assistant you already use.

## Quick start

Open `index.html` in a browser. Select **Try worked example** to follow a numerical integration task through a failed shortcut and an independently checked result. You can also serve the site from the repository root with `python -m http.server 8000`.

1. **Define one task.** Write the research goal, proposed code change, and expected behavior. Record a check and expected result, or leave them open to ask your assistant for help designing them.
2. **Prepare an AI prompt.** Review the generated text, paste what you choose into your coding assistant, and approve a check before requesting implementation.
3. **Record what actually happened.** Add decisions and reported results to the research map with optional references to the evidence. Select any point to continue that branch and send its context to your assistant.
4. **Hand off the work.** Download the selected branch as Markdown with the task, acceptance criteria, decisions, and observations.

The site keeps project records in the current browser and makes no calls to an AI service. A prompt comes with a visible preview and can be selected manually if clipboard permissions are unavailable. Download Markdown to keep a copy outside the browser.

## Evidence and project plan

- [Worked example and runnable benchmark](benchmarks/time-series-integration/README.md)
- [Course proposal and evaluation protocol](docs/proposal.md)

The public example has independently calculated answers. Comparative AI runs and the researcher pilot are planned.

## Verify locally

Run the workbench tests and the integration evaluator from the repository root:

```text
node --test tests/workbench.test.cjs
python benchmarks/time-series-integration/check.py
```
