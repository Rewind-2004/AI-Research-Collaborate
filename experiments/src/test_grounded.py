"""E6: feedback from execution instead of self-review (recommendations 1-3).

Reuses E1's answers (same drafts, same seeds), so only what happens *after* the draft differs.

  A_guard  A's answer -> automatic format check (lint, no LLM); if it flags a problem,
           one re-ask that names the problem.
  C_guard  the same format check applied to C's final answer.
  D        "test-grounded": A's answer -> format check + run the code on the examples the
           researcher can see (HumanEval: the docstring examples; DS-1000: the setup code
           shown in the prompt). If anything fails, the error is sent back and the model
           fixes the code (at most 2 rounds). Extra calls happen only when a check fails.

The hidden benchmark tests are used only for scoring, never as feedback.

  python test_grounded.py [--model qwen2.5-coder:7b]   -> results/E6[__model].jsonl
"""
import argparse
import ast
import json
import re
import subprocess

from execute import run_limited  # noqa: E402
import sys
import tempfile
from concurrent.futures import ThreadPoolExecutor

from execute import extract_code, run_tests
from llm import chat
from run_experiments import CONFIGS, DEFAULT_MODEL, RESULTS, TEMPERATURE, get_tasks

MAX_ROUNDS = 2


# ----------------------------------------------------------------------------- task parsing
def _blocks(prompt):
    return re.findall(r"```python\s*\n(.*?)```", prompt, re.S)


def he_info(task):
    src = _blocks(task["prompt"])[0]
    entry = re.findall(r"^def (\w+)\(", src, re.M)[-1]
    imports = "\n".join(l for l in src.splitlines() if l.startswith(("import ", "from ")))
    examples = []
    for m in re.finditer(r">>>\s*(.+)\n\s*([^\n>][^\n]*)", src):
        examples.append((m.group(1).strip(), m.group(2).strip()))
    pat = re.compile(rf"^\s*({entry}\(.*\))\s*(?:==|➞|=>|->|returns?|should return)\s*(.+?)\s*$", re.M)
    for m in pat.finditer(src):
        examples.append((m.group(1).strip(), m.group(2).strip().rstrip(".")))
    return entry, imports, examples


def ds_info(task):
    head = task["prompt"].split("BEGIN SOLUTION")[0]
    setup = _blocks(head + "\n```")[-1] if _blocks(head + "\n```") else ""
    m = re.search(r"```\s*\n\s*(\w+(?:\s*,\s*\w+)*)\s*=\s*\.\.\.", head)
    f = re.search(r"named\s+`?(\w+)`?", head.split("```")[-1])
    answer = [a.strip() for a in m.group(1).split(",")] if m else [f.group(1)] if f else ["result"]
    given = set()
    try:
        for node in ast.parse(setup).body:
            if isinstance(node, (ast.Assign, ast.AnnAssign)):
                for t in (node.targets if isinstance(node, ast.Assign) else [node.target]):
                    for n in ast.walk(t):
                        if isinstance(n, ast.Name):
                            given.add(n.id)
    except SyntaxError:
        pass
    return setup, answer, given


# ----------------------------------------------------------------------------- checks
def lint(task, code):
    """Format guard: cheap static checks, no execution. Returns a problem description or ''."""
    try:
        tree = ast.parse(code)
    except SyntaxError as e:
        return f"The code is not valid Python (SyntaxError: {e.msg}, line {e.lineno})."
    if task["source"] == "humaneval+":
        entry, _, _ = he_info(task)
        if not any(isinstance(n, ast.FunctionDef) and n.name == entry for n in tree.body):
            return f"The answer must define the function `{entry}` with a `def` line."
        return ""
    _, answer, given = ds_info(task)
    redefined = []
    for node in tree.body:
        if isinstance(node, (ast.Assign, ast.AnnAssign)):
            for t in (node.targets if isinstance(node, ast.Assign) else [node.target]):
                if isinstance(t, ast.Name) and t.id in given and t.id not in answer:
                    redefined.append(t.id)
    if redefined:
        names = ", ".join(f"`{n}`" for n in dict.fromkeys(redefined))
        return (f"The code re-assigns {names}, which the task already defines. The real inputs will "
                f"be different from the example, so do not re-create or overwrite them; only write "
                f"the code that computes `{', '.join(answer)}` from the existing variables.")
    return ""


def _run(program, timeout=15):
    with tempfile.TemporaryDirectory() as d:
        try:
            p = run_limited([sys.executable, "-I", "-c", program], cwd=d, capture_output=True,
                               text=True, timeout=timeout, env={"MPLBACKEND": "Agg", "PATH": "/usr/bin:/bin"})
        except subprocess.TimeoutExpired:
            return None, "The code did not finish within 15 seconds on the example input."
    if p.returncode != 0:
        lines = p.stderr.strip().splitlines() or ["unknown error"]
        return None, "Running it raised: " + lines[-1][:300]
    return p.stdout, ""


def visible_check(task, code):
    """Run the code on what the researcher can see. Returns a problem description or ''."""
    if task["source"] == "humaneval+":
        entry, imports, examples = he_info(task)
        prog = (f"{imports}\nimport json, math\n{code}\n\n_fails = []\n"
                f"for _c, _e in {examples!r}:\n"
                "    try:\n        _exp = eval(_e)\n    except Exception:\n        continue\n"
                "    try:\n        _out = eval(_c)\n"
                "    except SyntaxError:\n        continue\n"
                f"    except NameError as _x:\n        if '{entry}' not in str(_x): continue\n"
                "        _fails.append(f'{_c} raised NameError: {_x}'); continue\n"
                "    except Exception as _x:\n"
                "        _fails.append(f'{_c} raised {type(_x).__name__}: {_x}'); continue\n"
                "    _ok = _out == _exp or (isinstance(_out, float) and isinstance(_exp, (int, float))"
                " and math.isclose(_out, _exp, rel_tol=1e-6, abs_tol=1e-6))\n"
                "    if not _ok: _fails.append(f'{_c} returned {_out!r}, but the example says {_e}')\n"
                "print(json.dumps(_fails))\n")
        out, err = _run(prog)
        if err:
            return err
        fails = json.loads(out.strip().splitlines()[-1])
        return ("The task's examples fail:\n" + "\n".join(fails[:3])) if fails else ""
    setup, answer, _ = ds_info(task)
    prog = (f"{setup}\n\n{code}\n\n"
            + "".join(f"try:\n    {a}\nexcept NameError:\n"
                      f"    raise SystemExit('NameError: `{a}` was not set')\n" for a in answer))
    _, err = _run(prog)
    return err


# ----------------------------------------------------------------------------- repair calls
def reask(model, task, code, problem, seed, why):
    intro = ("An automatic format check found a problem:" if why == "format" else
             "We ran your code on the example given in the task:")
    return chat(model, f"{task['prompt']}\n\nYour previous answer:\n```python\n{code}\n```\n\n"
                       f"{intro}\n{problem}\n\nFix this. Keep everything else the same unless it is "
                       "wrong. Return the final code in the required format, in a single ```python block.",
                seed=seed, temperature=TEMPERATURE)


def totals(row, extra):
    return dict(n_calls=row["n_calls"] + len(extra),
                in_tokens=row["in_tokens"] + sum(c["in_tokens"] for c in extra),
                out_tokens=row["out_tokens"] + sum(c["out_tokens"] for c in extra),
                seconds=round(row["seconds"] + sum(c["seconds"] for c in extra), 2))


def unit(model, task, a_row, c_row):
    seed, out = a_row["seed"], []

    def scored(wf, code, extra, base, **kw):
        res = run_tests(task["program"](code))
        return dict(exp="E6", model=model, task_id=task["id"], source=task["source"], seed=seed,
                    workflow=wf, passed=res["passed"], error=res["error"], code=code,
                    **totals(base, extra), **kw)

    # A_guard and C_guard
    for wf, row in (("A_guard", a_row), ("C_guard", c_row)):
        code, extra = row["code"], []
        problem = lint(task, code)
        if problem:
            extra.append(reask(model, task, code, problem, seed, "format"))
            code = extract_code(extra[-1]["text"])
        out.append(scored(wf, code, extra, row, flagged=bool(problem), problem=problem))

    # D: format check + visible examples, repair up to MAX_ROUNDS
    code, extra, history = a_row["code"], [], []
    for rnd in range(MAX_ROUNDS + 1):
        problem = lint(task, code)
        why = "format"
        if not problem:
            problem, why = visible_check(task, code), "run"
        history.append(problem)
        if not problem or rnd == MAX_ROUNDS:
            break
        extra.append(reask(model, task, code, problem, seed, why))
        code = extract_code(extra[-1]["text"])
    out.append(scored("D", code, extra, a_row, rounds=len(extra), checks=history,
                      draft_check_passed=not history[0], final_check_passed=not history[-1]))
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--model", default=DEFAULT_MODEL)
    ap.add_argument("--workers", type=int, default=4)
    args = ap.parse_args()
    tag = "" if args.model == DEFAULT_MODEL else "__" + args.model.replace(":", "-")
    e1 = [json.loads(l) for l in (RESULTS / f"E1{tag}.jsonl").open()]
    rows = {(r["task_id"], r["seed"], r["workflow"]): r for r in e1}
    tasks = {t["id"]: t for t in get_tasks(CONFIGS["E1"])}
    out = RESULTS / f"E6{tag}.jsonl"
    done = {(r["task_id"], r["seed"]) for r in map(json.loads, out.open())} if out.exists() else set()
    todo = sorted({(t, s) for t, s, w in rows if w == "A" and (t, s) not in done and (t, s, "C") in rows})
    print(f"E6 [{args.model}]: {len(todo)} units", flush=True)

    def work(k):
        try:
            return unit(args.model, tasks[k[0]], rows[(*k, "A")], rows[(*k, "C")])
        except Exception as e:
            print(f"ERROR {k}: {e}", flush=True)
            return []

    with ThreadPoolExecutor(args.workers) as ex, out.open("a") as f:
        for i, res in enumerate(ex.map(work, todo), 1):
            for r in res:
                f.write(json.dumps(r) + "\n")
            f.flush()
            if res:
                print(f"[{i}/{len(todo)}] {res[0]['task_id']} seed={res[0]['seed']} "
                      + " ".join(f"{r['workflow']}={'P' if r['passed'] else 'F'}" for r in res), flush=True)


if __name__ == "__main__":
    main()
