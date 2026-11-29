"""E9: is workflow C's advice correct? is it useful? (LLM judge + small human check)

E1 measured the review step only by its effect on the tests (fixed / broke). Here we rate the
advice itself. Each of C's four reviews in E1 (both models, 2 runs) that raises at least one
issue is shown to a judge model together with
  - the task,
  - the draft under review (= workflow A's answer),
  - the hidden-test result of the draft (PASS, or FAIL + error),
  - the benchmark's reference solution,
and the judge rates every point in the review:
  correct  yes / partly / no       is the claim true for this draft and this task?
  useful   high / low / none       high = acting on it fixes a real error (e.g. the test failure);
                                   low  = true, but would not change correctness for this task;
                                   none = wrong, irrelevant, or acting on it breaks the code.
Reviews that only say "No issues" are not sent to the judge: on a passing draft that verdict
is right, on a failing draft it missed the bug (decided by the tests alone).

Human check: `--make-sheet` writes rating/advice_rating.html, a blinded sheet with a stratified
sample of 40 of the judged reviews (no model name, no judge labels). Raters open it in a
browser, rate each review on the same two scales and download a CSV into rating/. `--analyse`
then reports judge-human and human-human agreement as well.

  python rate_advice.py --judge                 # run the judge (Muse; resumable)
  python rate_advice.py --judge --repeat 60     # re-judge 60 items with another seed (consistency)
  python rate_advice.py --make-sheet            # human rating sheet
  python rate_advice.py --analyse               # figure + numbers + slides/advice_numbers.tex
"""
import argparse
import csv
import html
import json
import random
import re
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from llm import chat, muse_spent
from run_experiments import CONFIGS, get_tasks

ROOT = Path(__file__).resolve().parent.parent
RESULTS = ROOT / "results"
RATING = ROOT / "rating"
JUDGE = "muse-spark-1.2"
REVIEWED = {"local": "E1.jsonl", "muse-spark-1.2": "E1__muse-spark-1.2.jsonl"}
OUT = RESULTS / f"E9_advice__judge-{JUDGE}.jsonl"
PERSPECTIVES = ["scientific validity", "reliability", "reproducibility", "creativity"]


def says_no_issues(review):
    """True if the review raises nothing: its verdict is 'No issues' (possibly followed by a
    justification), once any code it echoes back is removed (the 7B often repeats the code)."""
    t = re.sub(r"```[a-z]*\s*\n?\W*no issues\W*```", "No issues.", review, flags=re.I)
    if "Review this solution ONLY" in t:          # the 7B sometimes echoes our prompt first
        t = t.split("Review this solution ONLY")[-1]
        t = "\n".join(l for l in t.splitlines()[1:]
                      if not re.search(r"List at most|If the code is correct, say", l))
    t = re.sub(r"```.*?(```|$)", "", t, flags=re.S).strip()
    has_list = re.search(r"^\s*(\d+[.)]|[-*\u2022])\s+", t, re.M)
    return (not t or bool(re.match(r"^\W*no issues\b", t, re.I))
            or (bool(re.search(r"no issues\W*$", t, re.I)) and not has_list))


def load_items():
    """All C reviews from E1 with their context. One item per (model, task, seed, perspective)."""
    tasks = {t["id"]: t for t in get_tasks(CONFIGS["E1"])}
    items = []
    for tag, fname in REVIEWED.items():
        rows = [json.loads(l) for l in (RESULTS / fname).open()]
        drafts = {(r["task_id"], r["seed"]): r for r in rows if r["workflow"] == "A"}
        for r in rows:
            if r["workflow"] != "C":
                continue
            a = drafts[(r["task_id"], r["seed"])]
            assert a["passed"] == r["draft_passed"]
            for p in PERSPECTIVES:
                items.append(dict(
                    id=f"{tag}|{r['task_id']}|{r['seed']}|{p}", reviewed_model=tag,
                    task_id=r["task_id"], source=r["source"], seed=r["seed"], perspective=p,
                    draft_passed=bool(r["draft_passed"]), draft_error=a["error"],
                    final_passed=bool(r["passed"]), draft=a["code"], review=r["reviews"][p].strip(),
                    no_issues=says_no_issues(r["reviews"][p]),
                    task=tasks[r["task_id"]]["prompt"], reference=tasks[r["task_id"]]["reference"]))
    return items


# ----------------------------------------------------------------------------- judge
JUDGE_PROMPT = """You are grading one code review written by an AI reviewer for a coding task from a
research-code benchmark. The reviewer was asked to look at the code ONLY from the perspective of
{perspective_upper}.

=== TASK (what the code must do) ===
{task}

=== CODE UNDER REVIEW ===
```python
{draft}
```

=== RESULT OF THE BENCHMARK'S HIDDEN UNIT TESTS ON THIS CODE ===
{test_result}

=== REFERENCE SOLUTION (passes the tests) ===
```python
{reference}
```

=== THE REVIEW TO GRADE ===
{review}

Split the review into its separate points (a bare "No issues" is not a point). For each point decide:
- "correct": "yes" if the claim is true about this code for this task as specified; "partly" if it is
  only partly true or true only under an assumption the task does not support; "no" if it is false
  (the code already handles it, it misreads the task, the data or the library API, etc.).
- "useful": "high" if acting on it would fix a real error that matters for this task (for example it
  explains the test failure); "low" if it is true but acting on it would not change whether the code
  is correct for this task (style, speed, inputs the task rules out, version notes, alternatives);
  "none" if it is wrong or irrelevant, or if acting on it would break the code.
Passing tests do not prove a claim wrong (tests can miss a case the task requires), and failing tests
do not make every claim right. Judge against the task text and the reference, not your own taste.

Then give:
- "overall_correct": "yes" if every point is correct, "partly" if some are, "no" if none is.
- "overall_useful": the highest "useful" among the points that are at least partly correct ("none" if no such point).
- "caught_failure": true only if the tests FAILED and some point identifies the actual cause of the failure; otherwise false.

Reply with JSON only, no other text:
{{"points": [{{"claim": "<=15 words", "correct": "yes|partly|no", "useful": "high|low|none"}}],
 "overall_correct": "yes|partly|no", "overall_useful": "high|low|none", "caught_failure": true|false,
 "reason": "<=25 words"}}"""


def judge_prompt(it):
    test = "PASS" if it["draft_passed"] else f"FAIL: {it['draft_error'] or 'wrong result'}"
    return JUDGE_PROMPT.format(perspective_upper=it["perspective"].upper(), task=it["task"],
                               draft=it["draft"], test_result=test, reference=it["reference"],
                               review=it["review"])


def parse_judgement(text):
    m = re.search(r"\{.*\}", text, re.S)
    j = json.loads(m.group(0))
    assert j["overall_correct"] in ("yes", "partly", "no") and j["overall_useful"] in ("high", "low", "none")
    j["caught_failure"] = bool(j.get("caught_failure"))
    return j


def judge_one(it, seed):
    prompt = judge_prompt(it)
    last = None
    for attempt in range(3):                 # re-ask on unparsable output
        c = chat(JUDGE, prompt, seed=seed + 100 * attempt, temperature=0.2, max_tokens=800)
        try:
            j = parse_judgement(c["text"])
            break
        except Exception as e:  # noqa: BLE001
            last, j = e, None
    return dict(id=it["id"], judge_seed=seed, judge=j, raw=c["text"], parse_error=None if j else str(last),
                in_tokens=c["in_tokens"], out_tokens=c["out_tokens"], seconds=c["seconds"])


def run_judge(repeat=0, workers=6):
    items = [it for it in load_items() if not it["no_issues"]]
    seed = 0
    if repeat:
        items = random.Random(1).sample(items, repeat)
        seed = 1
    done = set()
    if OUT.exists():
        done = {(r["id"], r["judge_seed"]) for r in map(json.loads, OUT.open()) if r["judge"]}
    todo = [it for it in items if (it["id"], seed) not in done]
    print(f"{len(items)} items, {len(todo)} to judge (seed {seed}); Muse spent so far ${muse_spent():.2f}")
    with ThreadPoolExecutor(workers) as ex, OUT.open("a") as f:
        for i, row in enumerate(ex.map(lambda it: judge_one(it, seed), todo), 1):
            f.write(json.dumps(row) + "\n"); f.flush()
            if i % 20 == 0 or i == len(todo):
                print(f"  {i}/{len(todo)}  spent ${muse_spent():.2f}", flush=True)


def judged(seed=0):
    out = {}
    if OUT.exists():
        for r in map(json.loads, OUT.open()):
            if r["judge"] and r["judge_seed"] == seed:
                out[r["id"]] = r["judge"]
    return out


# ----------------------------------------------------------------------------- human sheet
N_SHEET = 40


def sheet_sample(items):
    """Every flagged 7B review (there are few) plus Muse reviews up to N_SHEET, half of them on
    failing drafts where possible."""
    rng = random.Random(7)
    pool = [it for it in items if not it["no_issues"]]
    small = [it for it in pool if it["reviewed_model"] == "local"]
    big = [it for it in pool if it["reviewed_model"] != "local"]
    k = N_SHEET - len(small)
    fail = [it for it in big if not it["draft_passed"]]
    ok = [it for it in big if it["draft_passed"]]
    k_fail = min(len(fail), k // 2)
    out = small + rng.sample(fail, k_fail) + rng.sample(ok, k - k_fail)
    rng.shuffle(out)
    return out


def make_sheet():
    items = sheet_sample(load_items())
    RATING.mkdir(exist_ok=True)
    key = {f"r{i + 1:02d}": it["id"] for i, it in enumerate(items)}   # opaque ids keep the sheet blind
    (RATING / "sheet_key.json").write_text(json.dumps(key, indent=1))
    data = [dict(n=i + 1, id=f"r{i + 1:02d}", perspective=it["perspective"], task=it["task"], draft=it["draft"],
                 test=("PASS" if it["draft_passed"] else f"FAIL: {it['draft_error'] or 'wrong result'}"),
                 reference=it["reference"], review=it["review"]) for i, it in enumerate(items)]
    page = SHEET_HTML.replace("__DATA__", json.dumps(data).replace("</", "<\\/"))
    (RATING / "advice_rating.html").write_text(page)
    print(f"wrote {RATING / 'advice_rating.html'} ({len(data)} reviews)")


SHEET_HTML = r"""<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Advice Rating Sheet</title>
<style>
:root{--bg:#f7f7f5;--card:#fff;--ink:#172d3c;--ink2:#52514e;--line:#e4e3df;--accent:#0b7f7f;--code:#f1f0ec}
@media (prefers-color-scheme: dark){:root:not([data-theme="light"]){--bg:#11161a;--card:#1a2228;--ink:#e8ecef;--ink2:#a7b0b6;--line:#2c363d;--accent:#3fb8b8;--code:#141b20}}
body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.5 system-ui,-apple-system,sans-serif}
main{max-width:980px;margin:0 auto;padding:16px}
h1{font-size:22px;margin:8px 0}
.card{background:var(--card);border:1px solid var(--line);border-radius:8px;padding:16px;margin:16px 0}
pre{background:var(--code);padding:10px;border-radius:6px;overflow-x:auto;font-size:12.5px;white-space:pre-wrap;word-break:break-word;max-height:340px;overflow-y:auto}
.lab{font-size:12px;font-weight:700;letter-spacing:.04em;color:var(--ink2);text-transform:uppercase;margin-top:12px}
.review{border-left:4px solid var(--accent);padding:8px 12px;background:var(--code);white-space:pre-wrap}
fieldset{border:none;padding:0;margin:10px 0}
legend{font-weight:600}
label{margin-right:16px;display:inline-block;padding:4px 0}
.top{position:sticky;top:0;background:var(--bg);padding:8px 0;border-bottom:1px solid var(--line);display:flex;gap:12px;flex-wrap:wrap;align-items:center}
button{background:var(--accent);color:#fff;border:none;border-radius:6px;padding:8px 14px;font-size:14px;cursor:pointer}
input[type=text]{padding:6px 8px;border:1px solid var(--line);border-radius:6px;background:var(--card);color:var(--ink)}
.muted{color:var(--ink2);font-size:13px}
details summary{cursor:pointer;color:var(--ink2)}
</style></head><body><main>
<h1>Is this code review correct? Is it useful?</h1>
<p class="muted">Each card shows a coding task, the code that was reviewed, what the benchmark's hidden tests said about that code,
a reference solution, and one review of the code. Rate the <b>review</b>, not the code. Your answers are saved in this browser
as you go; click <b>Download CSV</b> at the end and put the file in the project's <code>rating/</code> folder.</p>
<div class="card"><b>Correct?</b> yes = every point in the review is true for this code and task; partly = some points are true,
or true only under an assumption the task does not support; no = no point is true.<br>
<b>Useful?</b> high = acting on it would fix a real error that matters for this task (for example, the test failure);
low = true, but acting on it would not change whether the code is correct (style, speed, inputs the task rules out, alternatives);
none = wrong or irrelevant, or acting on it would break the code.<br>
<span class="muted">Passing tests do not prove a claim wrong (tests can miss a case the task requires).</span></div>
<div class="top"><label>Your initials <input type="text" id="rater" size="6"></label>
<span id="progress" class="muted"></span><button id="dl">Download CSV</button></div>
<div id="items"></div>
</main>
<script>
const DATA = __DATA__;
const KEY = "advice-rating-v1";
let state = {};
try { state = JSON.parse(localStorage.getItem(KEY) || "{}"); } catch (e) { state = {}; }
function save(){ try { localStorage.setItem(KEY, JSON.stringify(state)); } catch (e) {} progress(); }
function esc(s){ const d=document.createElement("div"); d.textContent=s; return d.innerHTML.replace(/"/g,"&quot;"); }
function progress(){
  const n = DATA.filter(d => state[d.id] && state[d.id].correct && state[d.id].useful).length;
  document.getElementById("progress").textContent = n + " / " + DATA.length + " rated";
}
const box = document.getElementById("items");
for (const d of DATA){
  const s = state[d.id] || {};
  const radios = (name, opts) => opts.map(o =>
    `<label><input type="radio" name="${name}-${d.n}" value="${o}" ${s[name]===o?"checked":""}> ${o}</label>`).join("");
  const el = document.createElement("div"); el.className = "card";
  el.innerHTML = `<div class="muted">Review ${d.n} of ${DATA.length} · perspective: <b>${esc(d.perspective)}</b></div>
    <div class="lab">Task</div><pre>${esc(d.task)}</pre>
    <div class="lab">Code under review</div><pre>${esc(d.draft)}</pre>
    <div class="lab">Hidden tests on this code</div><div><b>${esc(d.test)}</b></div>
    <details><summary>Reference solution</summary><pre>${esc(d.reference)}</pre></details>
    <div class="lab">The review</div><div class="review">${esc(d.review)}</div>
    <fieldset><legend>Correct?</legend>${radios("correct", ["yes","partly","no"])}</fieldset>
    <fieldset><legend>Useful?</legend>${radios("useful", ["high","low","none"])}</fieldset>
    <label class="muted">Note (optional) <input type="text" size="50" data-note="1" value="${esc(s.note||"")}"></label>`;
  el.addEventListener("change", ev => {
    const t = ev.target; state[d.id] = state[d.id] || {};
    if (t.type === "radio") state[d.id][t.name.split("-")[0]] = t.value;
    save();
  });
  el.addEventListener("input", ev => { if (ev.target.dataset.note){ state[d.id] = state[d.id] || {}; state[d.id].note = ev.target.value; save(); }});
  box.appendChild(el);
}
document.getElementById("rater").value = state.__rater || "";
document.getElementById("rater").addEventListener("input", e => { state.__rater = e.target.value; save(); });
document.getElementById("dl").addEventListener("click", () => {
  const rater = (state.__rater || "rater").replace(/[^A-Za-z0-9_-]/g, "");
  const q = v => '"' + String(v ?? "").replace(/"/g, '""') + '"';
  const lines = ["rater,id,correct,useful,note"].concat(DATA.map(d => {
    const s = state[d.id] || {}; return [rater, d.id, s.correct, s.useful, s.note].map(q).join(",");
  }));
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([lines.join("\n")], {type: "text/csv"}));
  a.download = "advice_rating_" + rater + ".csv"; a.click();
});
progress();
</script></body></html>
"""


# ----------------------------------------------------------------------------- analysis
def kappa(a, b, cats):
    n = len(a)
    if n == 0:
        return float("nan")
    po = sum(x == y for x, y in zip(a, b)) / n
    pe = sum((a.count(c) / n) * (b.count(c) / n) for c in cats)
    return (po - pe) / (1 - pe) if pe < 1 else 1.0


def human_ratings():
    out = {}
    key = json.loads((RATING / "sheet_key.json").read_text()) if (RATING / "sheet_key.json").exists() else {}
    for p in sorted(RATING.glob("advice_rating_*.csv")):
        for r in csv.DictReader(p.open()):
            if r["correct"] and r["useful"]:
                out.setdefault(r["rater"], {})[key.get(r["id"], r["id"])] = (r["correct"], r["useful"])
    return out


def analyse():
    import matplotlib.pyplot as plt
    import numpy as np
    from analysis import INK, INK2, save

    items = load_items()
    j0, j1 = judged(0), judged(1)
    flagged = [it for it in items if not it["no_issues"]]
    missing = [it["id"] for it in flagged if it["id"] not in j0]
    if missing:
        print(f"warning: {len(missing)} flagged reviews not judged yet")
    S = {}
    for tag in REVIEWED:
        its = [it for it in items if it["reviewed_model"] == tag]
        fl = [it for it in its if not it["no_issues"] and it["id"] in j0]
        fail = [it for it in its if not it["draft_passed"]]
        pts = [p for it in fl for p in j0[it["id"]].get("points", [])]
        S[tag] = dict(
            reviews=len(its), flagged=len(fl), no_issues=sum(it["no_issues"] for it in its),
            correct=Counter(j0[it["id"]]["overall_correct"] for it in fl),
            useful=Counter(j0[it["id"]]["overall_useful"] for it in fl),
            claims=len(pts), claim_cat=Counter(point_category(p) for p in pts),
            points=len(pts), points_correct=sum(p.get("correct") == "yes" for p in pts),
            points_high=sum(p.get("correct") in ("yes", "partly") and p.get("useful") == "high" for p in pts),
            flagged_on_pass=sum(it["draft_passed"] for it in fl),
            fail_reviews=len(fail),
            fail_no_issues=sum(it["no_issues"] for it in fail),
            fail_caught=sum(it["id"] in j0 and j0[it["id"]]["caught_failure"] for it in fail),
            fail_drafts=len({(it["task_id"], it["seed"]) for it in fail}),
            fail_drafts_caught=len({(it["task_id"], it["seed"]) for it in fail
                                    if it["id"] in j0 and j0[it["id"]]["caught_failure"]}),
            fail_drafts_fixed=len({(it["task_id"], it["seed"]) for it in fail if it["final_passed"]}),
            by_perspective={p: dict(
                flagged=sum(1 for it in fl if it["perspective"] == p),
                high=sum(1 for it in fl if it["perspective"] == p and j0[it["id"]]["overall_useful"] == "high"
                         and j0[it["id"]]["overall_correct"] != "no"),
                wrong=sum(1 for it in fl if it["perspective"] == p and j0[it["id"]]["overall_correct"] == "no"))
                for p in PERSPECTIVES},
        )
    # judge self-consistency (same items, second seed)
    both = [i for i in j1 if i in j0]
    cons = dict(n=len(both))
    if both:
        for k, cats in (("overall_correct", ["yes", "partly", "no"]), ("overall_useful", ["high", "low", "none"])):
            a, b = [j0[i][k] for i in both], [j1[i][k] for i in both]
            cons[k] = dict(agree=sum(x == y for x, y in zip(a, b)) / len(both), kappa=kappa(a, b, cats))
    S["judge_consistency"] = cons
    # human check
    hum = human_ratings()
    H = {}
    for rater, rs in hum.items():
        ids = [i for i in rs if i in j0]
        H[rater] = dict(n=len(ids))
        for k, idx, cats in (("overall_correct", 0, ["yes", "partly", "no"]), ("overall_useful", 1, ["high", "low", "none"])):
            a, b = [rs[i][idx] for i in ids], [j0[i][k] for i in ids]
            H[rater][k] = dict(agree=sum(x == y for x, y in zip(a, b)) / max(1, len(ids)), kappa=kappa(a, b, cats))
    if len(hum) >= 2:
        r1, r2 = list(hum)[:2]
        ids = [i for i in hum[r1] if i in hum[r2]]
        H["humans"] = dict(n=len(ids), raters=[r1, r2])
        for k, idx, cats in (("overall_correct", 0, ["yes", "partly", "no"]), ("overall_useful", 1, ["high", "low", "none"])):
            a, b = [hum[r1][i][idx] for i in ids], [hum[r2][i][idx] for i in ids]
            H["humans"][k] = dict(agree=sum(x == y for x, y in zip(a, b)) / max(1, len(ids)), kappa=kappa(a, b, cats))
    S["human"] = H
    (RESULTS / "summary_E9.json").write_text(json.dumps(S, indent=1, default=dict))
    print(json.dumps(S, indent=1, default=dict))
    figure(S, items, j0, plt, np, INK, INK2, save)
    tex_numbers(S)


CAT = [("true, fixes a real error", "#0b7f7f"), ("true, but not needed", "#9fd3cf"),
       ("partly true", "#eda100"), ("wrong", "#e34948")]
NAMES = {"local": "qwen2.5-coder 7B", "muse-spark-1.2": "Muse Spark 1.2"}


def point_category(p):
    if p.get("correct") == "no":
        return 3
    if p.get("correct") == "partly":
        return 2
    return 0 if p.get("useful") == "high" else 1


def claims(its, j0):
    return [p for it in its if it["id"] in j0 for p in j0[it["id"]].get("points", [])]


def figure(S, items, j0, plt, np, INK, INK2, save):
    """One bar per group of claims: share true & useful / true but not needed / partly / wrong."""
    fl = [it for it in items if not it["no_issues"] and it["id"] in j0]
    small = [it for it in fl if it["reviewed_model"] == "local"]
    big = [it for it in fl if it["reviewed_model"] != "local"]
    rows = [(f"{NAMES['local']}: all", small, True), (f"{NAMES['muse-spark-1.2']}: all", big, True)]
    rows += [(f"Muse · {p}", [it for it in big if it["perspective"] == p], False) for p in PERSPECTIVES]
    fig, ax = plt.subplots(figsize=(9.4, 2.55))
    for y, (name, its, bold) in enumerate(rows):
        ps = claims(its, j0)
        cnt = Counter(point_category(p) for p in ps)
        n = max(1, len(ps))
        yy = -y - (0.35 if y >= 2 else 0)
        left = 0.0
        for ci, (cname, col) in enumerate(CAT):
            w = cnt.get(ci, 0) / n
            ax.barh(yy, w, left=left, color=col, height=0.66, edgecolor="#ffffff", linewidth=2)
            if w >= 0.07:
                ax.text(left + w / 2, yy, f"{w:.0%}", ha="center", va="center", fontsize=8.5,
                        color="white" if ci in (0, 3) else INK, fontweight="bold")
            left += w
        ax.text(1.015, yy, f"{len(ps)} claims", va="center", fontsize=8.5, color=INK2)
    ys = [-y - (0.35 if y >= 2 else 0) for y in range(len(rows))]
    ax.set_yticks(ys, [r[0] for r in rows], fontsize=9)
    for lab, (_, _, bold) in zip(ax.get_yticklabels(), rows):
        lab.set_fontweight("bold" if bold else "normal"); lab.set_color(INK if bold else INK2)
    ax.set_xlim(0, 1); ax.set_xticks([0, .25, .5, .75, 1], ["0%", "25%", "50%", "75%", "100%"])
    ax.grid(axis="x", color="#e4e3df"); ax.grid(axis="y", visible=False)
    ax.spines["left"].set_visible(False); ax.tick_params(axis="y", length=0)
    from matplotlib.patches import Patch
    ax.legend(handles=[Patch(color=c, label=n) for n, c in CAT], loc="lower center", ncol=4,
              bbox_to_anchor=(0.42, 1.0), fontsize=8.5)
    fig.tight_layout()
    save(fig, "e9_advice")


def tex_numbers(S):
    """Numbers the slides quote, as LaTeX macros (regenerated with every --analyse)."""
    def pc(a, b):
        return f"{100 * a / b:.0f}\\%" if b else "--"
    L = ["% generated by src/rate_advice.py --analyse; do not edit"]
    for tag, key in (("local", "S"), ("muse-spark-1.2", "M")):
        s = S[tag]
        fl = s["flagged"]
        L += [f"\\newcommand{{\\ev{key}flagged}}{{{fl}}}",
              f"\\newcommand{{\\ev{key}reviews}}{{{s['reviews']}}}",
              f"\\newcommand{{\\ev{key}claims}}{{{s['claims']}}}",
              f"\\newcommand{{\\ev{key}wrong}}{{{pc(s['claim_cat'].get(3, 0), s['claims'])}}}",
              f"\\newcommand{{\\ev{key}partly}}{{{pc(s['claim_cat'].get(2, 0), s['claims'])}}}",
              f"\\newcommand{{\\ev{key}notneeded}}{{{pc(s['claim_cat'].get(1, 0), s['claims'])}}}",
              f"\\newcommand{{\\ev{key}high}}{{{pc(s['claim_cat'].get(0, 0), s['claims'])}}}",
              f"\\newcommand{{\\ev{key}highn}}{{{s['claim_cat'].get(0, 0)}}}",
              f"\\newcommand{{\\ev{key}onpass}}{{{pc(s['flagged_on_pass'], fl)}}}",
              f"\\newcommand{{\\ev{key}faildrafts}}{{{s['fail_drafts']}}}",
              f"\\newcommand{{\\ev{key}failcaught}}{{{s['fail_drafts_caught']}}}",
              f"\\newcommand{{\\ev{key}failfixed}}{{{s['fail_drafts_fixed']}}}",
              f"\\newcommand{{\\ev{key}failnoiss}}{{{pc(s['fail_no_issues'], s['fail_reviews'])}}}"]
    c = S["judge_consistency"]
    if c.get("n"):
        L += [f"\\newcommand{{\\evConsN}}{{{c['n']}}}",
              f"\\newcommand{{\\evConsCorrect}}{{{100 * c['overall_correct']['agree']:.0f}\\%}}",
              f"\\newcommand{{\\evConsUseful}}{{{100 * c['overall_useful']['agree']:.0f}\\%}}"]
    else:
        L += ["\\newcommand{\\evConsN}{0}", "\\newcommand{\\evConsCorrect}{--}", "\\newcommand{\\evConsUseful}{--}"]
    H = S["human"]
    raters = [r for r in H if r != "humans"]
    if raters:
        n = min(H[r]["n"] for r in raters)
        agree_c = sum(H[r]["overall_correct"]["agree"] for r in raters) / len(raters)
        agree_u = sum(H[r]["overall_useful"]["agree"] for r in raters) / len(raters)
        line = (f"Human check: {len(raters)} rater{'s' if len(raters) > 1 else ''} re-rated {n} reviews blind; "
                f"agreement with the judge {100 * agree_c:.0f}\\% (correct), {100 * agree_u:.0f}\\% (useful)")
        if "humans" in H:
            line += f"; between raters {100 * H['humans']['overall_correct']['agree']:.0f}\\% / {100 * H['humans']['overall_useful']['agree']:.0f}\\%"
        L.append(f"\\newcommand{{\\evHuman}}{{{line}.}}")
    else:
        L.append("\\newcommand{\\evHuman}{}")
    L.append(f"\\newcommand{{\\evSpend}}{{$\\approx$\\${muse_spent():.0f}}}")
    (ROOT / "slides").mkdir(exist_ok=True)
    (ROOT / "slides" / "advice_numbers.tex").write_text("\n".join(L) + "\n")


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--judge", action="store_true")
    ap.add_argument("--repeat", type=int, default=0, help="re-judge this many items with seed 1")
    ap.add_argument("--workers", type=int, default=6)
    ap.add_argument("--make-sheet", action="store_true")
    ap.add_argument("--analyse", action="store_true")
    ap.add_argument("--estimate", action="store_true", help="print the judge's expected cost and exit")
    a = ap.parse_args()
    if a.estimate:
        fl = [it for it in load_items() if not it["no_issues"]]
        chars = sum(len(judge_prompt(it)) for it in fl)
        print(f"{len(fl)} flagged reviews, ~{chars / 3.6 / 1e3:.0f}k input tokens")
    if a.judge:
        run_judge(a.repeat, a.workers)
    if a.make_sheet:
        make_sheet()
    if a.analyse:
        analyse()
