"""The three workflows from the proposal.

A  Baseline              direct task prompt (1 call)
B  Checklist             task prompt + explicit practice checks (1 call)
C  Multiple perspectives draft -> 4 separate reviews -> synthesis (6 calls)

Each workflow takes (model, task_prompt, seed, context, length) and returns
{"response": final text, "calls": [per-call logs], ...}.
`context` is optional extra repository code placed before the task (Experiment 2).
`length` is "terse", "short" (default) or "long" instructions (Experiments 3 and 7).
"""
from llm import chat

CHECKLIST = {
    # Chain-of-Draft style (Xu et al. 2025): same checks, but notes of at most 5 words each
    "terse": """Before the code, check requirements, edge cases and the examples.
Keep each check to at most 5 words, 3 checks max. Then the final code.""",
    "short": """Before writing code, briefly check:
1. Requirements: exact inputs, outputs and return format.
2. Edge cases: empty input, zeros/negatives, ties, int vs float, NaN.
3. Correctness: trace the given examples through your solution.
Write at most 5 short lines of checks, then the final code.""",
    "long": """Before writing code, go through this research-software checklist:
1. Requirements: restate the exact inputs, outputs, types and return format.
2. Assumptions: list any assumption you make and check it against the task text.
3. Edge cases: empty input, single element, zeros, negatives, duplicates/ties,
   very large values, int vs float, NaN/None, unsorted input.
4. Correctness: trace every example in the task through your solution by hand.
5. Numerical issues: floating-point tolerance, integer overflow, rounding rules.
6. Library use: prefer well-known library functions over hand-written versions;
   use only APIs that exist in current numpy/pandas/scipy.
7. Reproducibility: no hidden global state, no unseeded randomness, no I/O.
8. Readability: clear names, no unused code.
Write at most 10 short lines of checks, then the final code.""",
}

PERSPECTIVES = {
    "scientific validity": "Do the assumptions in the code match what the task actually asks? "
                           "Is the method/formula/library call the right one?",
    "reliability": "What inputs or edge cases would make this code fail or give a wrong answer?",
    "reproducibility": "Would this code give the same result for another researcher "
                       "(determinism, library versions, deprecated APIs, hidden state)?",
    "creativity": "Is there a simpler or more standard alternative approach that is less error-prone?",
}
REVIEW_DETAIL = {
    "terse": "At most 2 problems, at most 10 words each. If correct, say 'No issues.' No code.",
    "short": "List at most 3 concrete problems, one line each. If the code is correct, say 'No issues.' Do not rewrite the code.",
    "long": "Think step by step about the code from this perspective only. For each problem give "
            "(a) the line or part of the code, (b) why it is a problem for this task, (c) a concrete fix. "
            "List at most 5 problems. If the code is correct, say 'No issues.' Do not rewrite the whole code.",
}


def _wrap(task_prompt, context):
    if not context:
        return task_prompt
    return (f"Existing code in the project repository (for context):\n```python\n{context}\n```\n\n"
            f"Task:\n{task_prompt}")


def baseline(model, task_prompt, seed=0, context="", length="short", temperature=0.2):
    c = chat(model, _wrap(task_prompt, context), seed=seed, temperature=temperature)
    return {"response": c["text"], "calls": [c]}


def checklist(model, task_prompt, seed=0, context="", length="short", temperature=0.2):
    c = chat(model, _wrap(task_prompt, context) + "\n\n" + CHECKLIST[length],
             seed=seed, temperature=temperature)
    return {"response": c["text"], "calls": [c]}


def perspectives(model, task_prompt, seed=0, context="", length="short", temperature=0.2, draft=None):
    """draft: optionally reuse workflow A's output as the draft (same prompt, same seed)."""
    base = _wrap(task_prompt, context)
    draft = draft or baseline(model, task_prompt, seed, context, temperature=temperature)
    calls = list(draft["calls"])
    reviews = {}
    for name, question in PERSPECTIVES.items():
        c = chat(model, f"{base}\n\nProposed solution:\n{draft['response']}\n\n"
                        f"Review this solution ONLY from the perspective of {name.upper()}: {question}\n"
                        f"{REVIEW_DETAIL[length]}",
                 seed=seed, temperature=temperature, max_tokens=400)
        reviews[name] = c["text"]
        calls.append(c)
    joined = "\n\n".join(f"[{k}]\n{v}" for k, v in reviews.items())
    c = chat(model, f"{base}\n\nProposed solution:\n{draft['response']}\n\n"
                    f"Independent reviews:\n{joined}\n\n"
                    "Combine the reviews into a short action list (max 4 bullets), keeping only points "
                    "that are actually correct for this task; reviewers can be wrong. "
                    "Then write the final corrected code. If no change is needed, repeat the original code.",
             seed=seed, temperature=temperature)
    calls.append(c)
    return {"response": c["text"], "calls": calls, "draft": draft["response"], "reviews": reviews}


WORKFLOWS = {"A": baseline, "B": checklist, "C": perspectives}
