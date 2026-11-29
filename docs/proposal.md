# Research Compass

## Goal

How can scientists use AI coding tools productively without first becoming professional software engineers? Research Compass helps graduate students, postdocs, and other researchers turn an AI-assisted coding task into a change they can check, explain, and hand off to a collaborator. Our first use case is a researcher adding or changing a Python analysis step with a result that could influence a scientific conclusion.

## What we will build

Research Compass is a static website backed by a GitHub repository. A researcher defines one task, identifies the inputs and outputs, and records an independent check with an expected answer or tolerance. If they are unsure how to verify the task, the site prepares a prompt that helps them design a check before generating code. Early exploration can start with a hand calculation. Paper analyses and shared tools receive guidance on reproducibility, error handling, and handoff.

Researchers copy a structured prompt into an AI coding assistant they already use. It asks the assistant to review scientific assumptions, correctness, reproducibility, reliability, data handling, and viable alternatives. It requests a short set of actions and explains trade-offs when there is a real choice. The researcher approves the checks, decides how to proceed, and records what happened after running the code. The research map keeps alternative decisions and observations together. At each decision point, the site prepares a prompt using the task brief and that branch's history, so the assistant can propose a diagnostic or next experiment tied to the actual evidence. A Markdown export lets a labmate review or reproduce the selected workflow.

The site stores project records in the browser and the researcher decides what to share with an external assistant. The repository includes a stage-based playbook, copy-ready prompts, worked examples, and a public benchmark starter. The first example illustrates how ignoring irregular time intervals can return a plausible yet wrong scientific result.

## How we will evaluate it

1. **Benchmark verification practices.** Prepare three scoped scientific coding tasks, covering numerical integration, tabular cleaning, and fitting. Each has a fixed task specification, synthetic inputs, a reference implementation, and an independent evaluator. The starter in this repository has public examples. Prepare held-out cases for scored runs and keep them away from the assistant during the task.
2. **Compare three workflows.** Give each condition the same task facts and starter files. Compare a direct implementation request, a verification-first workflow, and verification-first plus the six-perspective review. Start with three independent runs per task and condition using a fixed model version, settings, time and tool budget. Run a prewritten evaluator on final submissions. Report task-level correctness and critical scientific errors, plus elapsed time, turns, and token use. Record whether proposed reviews identify predefined issues and whether they introduce unsupported findings. Treat this as a pilot and report results by task and by run.
3. **Test prompt length and context separately.** For prompt length, hold requirements and facts fixed and vary verbosity. For context, hold the task, prompt, and relevant files fixed and vary the amount of unrelated repository material supplied. These follow-up experiments address different questions from the comparison of verification practices.
4. **Pilot with researchers.** Ask 4–6 volunteers who use research code to complete a small task and swap exported records. Observe how often a labmate can identify the acceptance criteria, rerun the check, and explain the chosen next step without contacting the author. Record completion time, friction points, and unclear wording. Use the observations to revise the workbench and playbook.

## Deliverables and milestones

| Milestone | Deliverable |
| --- | --- |
| First usable release | Static workbench, stage checklists, reusable prompts, a worked example and Markdown handoff |
| Evaluation | Reusable synthetic tasks, reference answers, evaluator, experiment protocol and run logs |
| Pilot report | Findings from the held-out tests and labmate handoffs, with recommendations linked to the evidence behind them |

For a four-person team, proposed ownership is the workbench, scientific tasks and reference answers, controlled evaluation, and researcher pilot and playbook. The work builds on accessible practices for research computing and reproducible software. Caltech’s Schmidt Academy is a potential feedback channel and future campus home for the materials. [Wilson et al.](https://doi.org/10.1371/journal.pcbi.1005510) · [Taschuk and Wilson](https://doi.org/10.1371/journal.pcbi.1005412) · [Caltech Schmidt Academy](https://www.sase.caltech.edu/)
