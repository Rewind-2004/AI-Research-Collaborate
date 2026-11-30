"""Run the experiments. Results are appended to results/<exp>[__<model>].jsonl (resumable).

  E1  workflow comparison   A/B/C, 60 tasks (30 HumanEval+ / 30 DS-1000), 2 seeds
                            (the two seeds also give the reproducibility analysis)
  E2  extra context         A/B/C with ~4k tokens of unrelated repository code (seed 0)
                            -> compare with E1 seed 0 (no extra context)
  E3  prompt length/detail  B and C with long, detailed instructions (seed 0)
                            -> compare with E1 seed 0 (short instructions)
  E4  background knowledge  A only, 90 DS-1000 tasks x {none, relevant docs, irrelevant docs}
  E7  terse instructions    B and C with Chain-of-Draft style terse instructions (seed 0)
  E8  more runs             A and B with seeds 2-4 (5 runs in total with E1)
  (E5 = fix_synthesis.py, E6 = test_grounded.py)

Usage:
  python run_experiments.py E1                         # local qwen2.5-coder:7b (Ollama)
  python run_experiments.py E1 --model claude-opus-5-5 # Claude (needs ANTHROPIC_API_KEY)
  python run_experiments.py E1 --model muse-spark-1.2  # Meta Muse (needs MUSE_* in .env)
"""
import argparse
import json
import random
import threading
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from benchmarks import load_tasks, _humaneval_plus, _ds1000
from execute import extract_code, run_tests
from workflows import baseline, checklist, perspectives

ROOT = Path(__file__).resolve().parent.parent
RESULTS = ROOT / "results"
TEMPERATURE = 0.7       # realistic chat setting; lets us measure run-to-run variation
DEFAULT_MODEL = "qwen2.5-coder:7b"

CONFIGS = {
    "E1": dict(seeds=[0, 1], contexts=[0], lengths=["short"], backgrounds=["none"], wf="ABC"),
    "E2": dict(seeds=[0], contexts=[4000], lengths=["short"], backgrounds=["none"], wf="ABC"),
    "E3": dict(seeds=[0], contexts=[0], lengths=["long"], backgrounds=["none"], wf="BC"),
    "E4": dict(seeds=[0], contexts=[0], lengths=["short"],
               backgrounds=["none", "relevant", "irrelevant"], wf="A", ds_only=90),
    # E7: terse (Chain-of-Draft style) instructions -> compare with E1 seed 0 (short) and E3 (long)
    "E7": dict(seeds=[0], contexts=[0], lengths=["terse"], backgrounds=["none"], wf="BC"),
    # E8: three more runs of A and B -> with E1's two seeds, 5 runs to measure run-to-run noise
    "E8": dict(seeds=[2, 3, 4], contexts=[0], lengths=["short"], backgrounds=["none"], wf="AB"),
}


def get_tasks(cfg):
    valid = set(json.loads((ROOT / "data" / "valid_ids.json").read_text()))
    if cfg.get("ds_only"):
        bg = json.loads((ROOT / "data" / "background.json").read_text())
        pool = [t for t in _ds1000() if t["id"] in valid and t["id"] in bg]
        tasks = random.Random(0).sample(pool, cfg["ds_only"])
        for t in tasks:
            t["background"] = bg[t["id"]]
        return tasks
    return load_tasks(30, seed=0, valid_ids=valid)


def distractor_code(task_id, n_tokens):
    """Unrelated functions from other HumanEval+ tasks, ~n_tokens long (4 chars/token)."""
    if n_tokens == 0:
        return ""
    pool = [t for t in _humaneval_plus() if t["id"] != task_id]
    random.Random(task_id).shuffle(pool)
    out, size = [], 0
    for t in pool:
        if size >= 4 * n_tokens:
            break
        out.append(t["reference"].strip())
        size += len(out[-1])
    return "\n\n\n".join(out)


def with_background(task, kind):
    if kind == "none":
        return task["prompt"]
    return ("Reference documentation (may or may not be relevant):\n"
            f"{task['background'][kind]}\n\n---\n\n{task['prompt']}")


def score(task, result):
    code = extract_code(result["response"])
    res = run_tests(task["program"](code))
    calls = result["calls"]
    row = {"passed": res["passed"], "error": res["error"], "n_calls": len(calls),
           "in_tokens": sum(c["in_tokens"] for c in calls),
           "out_tokens": sum(c["out_tokens"] for c in calls),
           "seconds": round(sum(c["seconds"] for c in calls), 2),
           "code": code, "response": result["response"]}
    if "reviews" in result:
        row["reviews"] = result["reviews"]
        row["draft_passed"] = run_tests(task["program"](extract_code(result["draft"])))["passed"]
    return row


def run_unit(exp, model, cfg, task, seed, ctx, length, bg):
    prompt = with_background(task, bg)
    kw = dict(seed=seed, context=distractor_code(task["id"], ctx), length=length, temperature=TEMPERATURE)
    rows = []
    a = baseline(model, prompt, **kw)
    if "A" in cfg["wf"]:
        rows.append(("A", score(task, a)))
    if "B" in cfg["wf"]:
        rows.append(("B", score(task, checklist(model, prompt, **kw))))
    if "C" in cfg["wf"]:
        rows.append(("C", score(task, perspectives(model, prompt, draft=a, **kw))))
    return [dict(exp=exp, model=model, task_id=task["id"], source=task["source"], seed=seed,
                 context_tokens=ctx, length=length, background=bg, workflow=w, **r) for w, r in rows]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("exp", choices=CONFIGS)
    ap.add_argument("--model", default=DEFAULT_MODEL)
    ap.add_argument("--limit", type=int, default=None)
    ap.add_argument("--workers", type=int, default=4)
    args = ap.parse_args()
    cfg = CONFIGS[args.exp]

    tasks = get_tasks(cfg)[: args.limit]
    RESULTS.mkdir(exist_ok=True)
    tag = "" if args.model == DEFAULT_MODEL else "__" + args.model.replace(":", "-")
    out = RESULTS / f"{args.exp}{tag}.jsonl"
    key = lambda tid, s, c, L, b: (tid, s, c, L, b)
    done = set()
    if out.exists():
        for l in out.open():
            r = json.loads(l)
            done.add(key(r["task_id"], r["seed"], r["context_tokens"], r["length"], r["background"]))
    units = [(t, s, c, L, b) for s in cfg["seeds"] for t in tasks for c in cfg["contexts"]
             for L in cfg["lengths"] for b in cfg["backgrounds"]
             if key(t["id"], s, c, L, b) not in done]
    print(f"{args.exp} [{args.model}]: {len(units)} units to run ({len(done)} done) -> {out.name}", flush=True)

    lock = threading.Lock()
    counter = [0]

    def work(u):
        try:
            rows = run_unit(args.exp, args.model, cfg, *u)
        except Exception as e:  # keep going; the unit is retried on the next run
            print(f"ERROR {u[0]['id']}: {e}", flush=True)
            return
        with lock:
            with out.open("a") as f:
                for r in rows:
                    f.write(json.dumps(r) + "\n")
            counter[0] += 1
            print(f"[{counter[0]}/{len(units)}] {u[0]['id']} seed={u[1]} ctx={u[2]} {u[3]} bg={u[4]} "
                  + " ".join(f"{r['workflow']}={'P' if r['passed'] else 'F'}" for r in rows), flush=True)

    with ThreadPoolExecutor(args.workers) as ex:
        list(ex.map(work, units))


if __name__ == "__main__":
    main()
