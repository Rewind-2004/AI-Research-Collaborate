# Research Compass

**How can we help scientists use AI coding tools productively without requiring them to first become professional software engineers?**

Research Compass is a website that turns software engineering best practices into concrete, stage-appropriate steps for researchers (PhD students, postdocs, faculty) who write code with AI assistants.

AI amplifies the habits of the people using it. With good practices, it opens up research that used to need a dedicated engineer. Without them, hidden bugs, security holes and technical debt pile up quickly. Vibe coding is fine for ideas and prototypes, so the advice here scales with the stage of the project.

## What the site does

1. **Describe and verify.** The researcher states the research question, what the code must do, and how they will know the code is right. The review stays locked until all three are written, because deciding how to verify results before the code exists is the most important habit when AI writes the code.
2. **Six-lens review.** The plan is checked from six perspectives. Each finding is marked *blind spot*, *watch* or *covered* and comes with a question for the researcher to answer:
   - Scientific validity
   - Correctness and testing
   - Reproducibility
   - Reliability and maintenance
   - Data and security
   - Creativity and alternatives
3. **Recommendations and options.** You get 3–5 prioritised actions and 2–3 alternative approaches. Each approach lists its assumptions, trade-offs, requirements, effort and when it is the best choice. The researcher picks one.
4. **Research map.** Each decision and result becomes a station on a branching map. Suggestions for next steps use the whole path so far, so earlier decisions and results shape later advice.
5. **Playbook.** Checklists and copy-ready prompt templates for four stages: Explore, Prototype, Paper analysis and Community tool.
6. **Evidence.** The benchmark studies we plan to run (context size, prompt size, practice comparison, review usefulness) and a shared task suite with hidden tests. None has results yet.

## Proposal coverage

| Proposal outcome | Where it lives | Status |
|---|---|---|
| Website / repository with best practices | This site, Playbook section | Draft |
| Reusable prompts, checklists, workflow templates | Playbook | Draft |
| Datasets for implementing, testing, sharing | Evidence: task suite with hidden tests | Planned |
| AI suggests next steps from accumulated context | Research map | Working demo |
| Recommendations update along branching paths | Research map | Working demo |
| Benchmarks of context size and prompt size | Evidence, studies 1–2 | Planned |

## Review modes

- **Checklist mode (default).** On GitHub Pages or a local copy, reviews and next-step suggestions come from built-in rules in `script.js`. No API key or server is needed.
- **Live AI mode.** When the page is opened as a claude.ai artifact, it asks Claude for a review written for the specific project. If that call fails, it falls back to checklist mode.

The opening example (TESS transit fitting) was written in advance and is labelled as an example on the page.

## Run locally

No build step. Open `index.html` in a browser, or serve the folder:

```bash
python3 -m http.server 8000
# then visit http://localhost:8000
```

## Files

| File | Purpose |
|---|---|
| `index.html` | Page structure and fixed text |
| `style.css` | Layout, colours (white, black, Caltech orange), responsive rules |
| `script.js` | Form gate, review rendering, checklist review, research map, playbook |
| `.nojekyll` | Serve files on GitHub Pages as they are |

Map progress and checklist ticks are saved only in the viewer's browser (localStorage).

## Status

Draft prototype for team discussion. Its advice is a starting point and does not replace a human code review.
