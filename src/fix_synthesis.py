"""E5: test one recommended fix for workflow C, reusing E1's drafts and reviews.

In E1 the synthesis step often rewrote DS-1000 answers as a full script that re-creates
the example data (overwriting the test inputs). Here only the synthesis call is re-run,
with a prompt that (1) restates the required output format and (2) says to keep the draft
unchanged when no reviewer found a real problem. Everything else (draft, reviews, seed) is
identical to E1, so C_fixed - C is the effect of the synthesis prompt alone.

  python fix_synthesis.py [--model qwen2.5-coder:7b]  -> results/E5[__model].jsonl
"""
import argparse
import json
from concurrent.futures import ThreadPoolExecutor

from execute import extract_code, run_tests
from llm import chat
from run_experiments import CONFIGS, DEFAULT_MODEL, RESULTS, TEMPERATURE, get_tasks

FIXED_SYNTHESIS = (
    "Combine the reviews into a short action list (max 4 bullets), keeping only points "
    "that are actually correct for this task; reviewers can be wrong. "
    "If no reviewer found a real problem, keep the proposed solution exactly as it is.\n"
    "Then write the final code in EXACTLY the same format the task asks for "
    "(e.g. only the code that fills in the solution; do NOT re-create example inputs or "
    "variables that the task already defines), in a single ```python block."
)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--model", default=DEFAULT_MODEL)
    ap.add_argument("--workers", type=int, default=4)
    args = ap.parse_args()
    tag = "" if args.model == DEFAULT_MODEL else "__" + args.model.replace(":", "-")
    e1 = [json.loads(l) for l in (RESULTS / f"E1{tag}.jsonl").open()]
    drafts = {(r["task_id"], r["seed"]): r["response"] for r in e1 if r["workflow"] == "A"}
    c_rows = [r for r in e1 if r["workflow"] == "C"]
    tasks = {t["id"]: t for t in get_tasks(CONFIGS["E1"])}
    out = RESULTS / f"E5{tag}.jsonl"
    done = {(r["task_id"], r["seed"]) for r in map(json.loads, out.open())} if out.exists() else set()
    todo = [r for r in c_rows if (r["task_id"], r["seed"]) not in done]
    print(f"E5 [{args.model}]: {len(todo)} units", flush=True)

    def work(r):
        t = tasks[r["task_id"]]
        joined = "\n\n".join(f"[{k}]\n{v}" for k, v in r["reviews"].items())
        c = chat(args.model, f"{t['prompt']}\n\nProposed solution:\n{drafts[(r['task_id'], r['seed'])]}\n\n"
                             f"Independent reviews:\n{joined}\n\n{FIXED_SYNTHESIS}",
                 seed=r["seed"], temperature=TEMPERATURE)
        code = extract_code(c["text"])
        res = run_tests(t["program"](code))
        return dict(exp="E5", model=args.model, task_id=r["task_id"], source=r["source"], seed=r["seed"],
                    workflow="C_fixed", passed=res["passed"], error=res["error"],
                    synth_in_tokens=c["in_tokens"], synth_out_tokens=c["out_tokens"],
                    seconds=c["seconds"], code=code, response=c["text"])

    with ThreadPoolExecutor(args.workers) as ex, out.open("a") as f:
        for i, row in enumerate(ex.map(work, todo), 1):
            f.write(json.dumps(row) + "\n"); f.flush()
            print(f"[{i}/{len(todo)}] {row['task_id']} seed={row['seed']} {'P' if row['passed'] else 'F'}", flush=True)


if __name__ == "__main__":
    main()
