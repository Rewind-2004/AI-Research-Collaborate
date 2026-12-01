# Research Compass

## Goal

How can scientists use AI coding tools productively without first becoming professional software engineers? Research Compass helps graduate students, postdocs, and other researchers turn an AI-assisted coding task into a change they can check, explain, and hand off to a collaborator. Our first use case is a researcher adding or changing a Python analysis step with a result that could influence a scientific conclusion.

## Research workflow

> **Update after E1–E9.** The experiments changed the main flow. The website now follows the four-step guide: ask plainly, check the format, run a check you trust, fix with the exact error ([guide](guide.md), [results](results.md)). Self-review of code never beat the plain prompt in our experiments, so the six-lens review described below is now an optional, experimental *plan* review. E10 tests it on scientific tasks.

A scientist enters the question, planned code change and an independent criterion for success. Research Compass calls the chosen model inside the website. The researcher can use an official OpenAI or Anthropic API or specify a compatible API URL, model and personal key. Context is sent on explicit review or next-step requests.

The review examines scientific validity, correctness and testing, reproducibility, reliability, data handling, and alternatives. Each finding has a status, a reason grounded in the brief, and a check the researcher can perform. A covered item means the plan addresses it. The user compares two or three approaches with their assumptions, trade-offs and requirements and records a choice or a revised approach on a map. After a result is recorded, AI uses the brief, earlier decisions, methods, acceptance criteria and observations on that path to propose next experiments and explain what different outcomes would imply. The researcher chooses which branch to pursue.

The stage-based playbook supplies reusable checks and prompts for exploration, prototypes, paper analyses and community tools. A synthetic integration task with independent expected values gives new users a reproducible example of an error that changes the conclusion while the code runs successfully.

## Prior work and implementation choices

- Anthropic describes layered review, a second assessment of findings, and testing reviewers on past failures and known-clean changes. We adapted these ideas to the research proposal: every finding requests a concrete check, researchers can request a separate verification pass, and the study will count both missed scientific errors and unsupported findings. Both passes use the configured model; researchers verify scientific claims against independent evidence. [How the Claude Code team does code review](https://claude.dev/blog/solving-code-review-at-anthropic/)
- PR-Agent’s model handler resolves provider-specific configuration, including API base addresses. Its configuration pattern informed the explicit destination and provider-bound key in our browser client. We implemented the small adapter in this repository; the LiteLLM backend is a possible reference for an institutional gateway. [PR-Agent provider implementation](https://github.com/The-PR-Agent/pr-agent/blob/main/pr_agent/algo/ai_handlers/litellm_ai_handler.py)
- Scientific Python's project template and CI guide show how maintainers share executable checks with contributors. We adapted the push and pull-request testing pattern to run our UI logic, numerical evaluator and browser workflow. Researchers moving a prototype into a reusable Python package can use the upstream template directly. [Scientific Python template](https://github.com/scientific-python/cookie) · [CI guide](https://github.com/scientific-python/cookie/blob/main/docs/guides/gha_basic.md)

## How we will evaluate it

1. **Benchmark verification practices.** *Status: built for E10 ([`experiments/sci_tasks/`](../experiments/sci_tasks/)), with hidden hand-computed cases and a validation check.* Prepare three scoped scientific coding tasks, covering numerical integration, tabular cleaning, and fitting. Each has a fixed task specification, synthetic inputs, a reference implementation, and an independent evaluator. The starter in this repository has public examples. Prepare held-out cases for scored runs and keep them away from the assistant during the task.
2. **Compare three workflows.** *Status: E1 compared a direct request, a checklist and a multi-perspective review on HumanEval+ and DS-1000 with two models; E6 added execution feedback; E8 ran up to five seeds; E9 rated the reviews. E10 repeats the comparison on the scientific tasks, with the plan review and the guide's pipeline.* Give each condition the same task facts and starter files. Compare a direct implementation request, a verification-first workflow, and verification-first plus the six-perspective review. Start with three independent runs per task and condition using a fixed model version, settings, time and tool budget. Run a prewritten evaluator on final submissions. Report task-level correctness and critical scientific errors, plus elapsed time, turns, and token use. Record whether proposed reviews identify predefined issues and whether they introduce unsupported findings. Treat this as a pilot and report results by task and by run.
3. **Test prompt length and context separately.** *Status: E3 and E7 (instruction length) and E2 (unrelated context) are complete on the benchmarks.* For prompt length, hold requirements and facts fixed and vary verbosity. For context, embed the same edit in small, medium and larger codebases, keeping relevant files and the scientific acceptance criteria fixed. Compare a targeted file set with larger context under a documented model window. Record repository size, supplied tokens, truncation and unrelated edits. These follow-up experiments address different questions from the comparison of verification practices.
4. **Pilot with researchers.** *Status: not started.* Ask 4–6 volunteers who use research code to complete a small task and swap exported records. Observe how often a labmate can identify the acceptance criteria, rerun the check, and explain the chosen next step without contacting the author. Record completion time, friction points, and unclear wording. Use the observations to revise the workbench and playbook.

## Deliverables and milestones

| Milestone | Deliverable |
| --- | --- |
| First usable release | Workbench built on the four-step guide, in-browser format check, fix prompts, branching research map, stage checklists, runnable example and Markdown handoff (done) |
| Evaluation | E1–E9 on public benchmarks (done); E10 scientific tasks, reference answers, evaluator and protocol (Gemma 4 26B run done; second model pending) |
| Pilot report | Findings from the held-out tests and labmate handoffs, with recommendations linked to the evidence behind them (planned) |

For a four-person team, proposed ownership is the workbench, scientific tasks and reference answers, controlled evaluation, and researcher pilot and playbook. The work builds on accessible practices for research computing and reproducible software. Caltech’s Schmidt Academy is a potential feedback channel and future campus home for the materials. [Wilson et al.](https://doi.org/10.1371/journal.pcbi.1005510) · [Taschuk and Wilson](https://doi.org/10.1371/journal.pcbi.1005412) · [Caltech Schmidt Academy](https://www.sase.caltech.edu/)
