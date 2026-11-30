"""Figures + summary numbers for the slides, comparing the small local model with Meta's Muse.

  python make_figures.py      -> figures/m_*.pdf, figures/r*_*.pdf, results/summary_models.json

Every figure has one panel per model (same y-scale where the measure is the same) and the
workflow colours from analysis.py. Paired tests are exact McNemar on the same (task, run).
"""
import json
from itertools import product

import matplotlib.pyplot as plt
import numpy as np
import pandas as pd
from matplotlib.patches import Patch

from analysis import INK, INK2, WF_COLORS, ci95, load_tag, paired, save, RESULTS
from llm import price

MODELS = {"local": "qwen2.5-coder 7B (local)", "muse-spark-1.2": "Meta Muse Spark 1.2"}
COL = dict(WF_COLORS, D="#008300", C_skip="#eda100", C_fixed="#6250d6",
           A_guard=WF_COLORS["A"], C_guard=WF_COLORS["C"])
HATCH = {"A_guard": "////", "C_guard": "////"}
LABEL = {"A": "A\nbaseline", "B": "B\nchecklist", "C": "C\nmulti-persp.", "D": "D\ntest-grounded",
         "C_skip": "C + skip\nrule", "C_fixed": "C + format\nsynthesis", "A_guard": "A +\nformat guard",
         "C_guard": "C +\nformat guard"}
plt.rcParams.update({"hatch.color": "white", "hatch.linewidth": 1.2})
OUT = {}


def L(exp, tag):
    df = load_tag(exp, tag)
    return df


def pct(x):
    return f"{x:.0%}"


def panels(n=2, w=10, h=3.6, sharey=True):
    fig, axes = plt.subplots(1, n, figsize=(w, h), sharey=sharey)
    return fig, np.atleast_1d(axes)


def bars(ax, names, vals, cis=None, colors=None, hatches=None, labels=None, ylim=1.0, tick_fs=9):
    x = np.arange(len(names))
    colors = colors or [COL.get(n, INK2) for n in names]
    bs = ax.bar(x, vals, width=0.68, color=colors, edgecolor="#f7f7f5", linewidth=2,
                hatch=None, zorder=2)
    for b, n in zip(bs, names):
        if hatches and hatches.get(n):
            b.set_hatch(hatches[n])
    if cis is not None:
        lo = [v - c[0] for v, c in zip(vals, cis)]
        hi = [c[1] - v for v, c in zip(vals, cis)]
        ax.errorbar(x, vals, yerr=[lo, hi], fmt="none", ecolor=INK2, elinewidth=1, capsize=3, zorder=3)
    for xi, v, c in zip(x, vals, cis if cis is not None else [None] * len(vals)):
        top = c[1] if c is not None else v
        ax.text(xi, top + 0.02 * ylim, pct(v), ha="center", va="bottom", fontsize=9.5, color=INK,
                fontweight="bold")
    ax.set_xticks(x, labels or [LABEL.get(n, n) for n in names], fontsize=tick_fs)
    ax.set_ylim(0, ylim)
    return bs


def rate_ci(s):
    s = s.astype(float)
    return s.mean(), ci95(s.values)


def title(ax, tag, extra=""):
    ax.set_title(MODELS[tag] + extra, fontsize=10.5, color=INK, loc="left", fontweight="bold")


def ptxt(p):
    return "p<0.001" if p < 0.001 else f"p={p:.2f}" if p >= 0.01 else f"p={p:.3f}"


# ----------------------------------------------------------------------------- E1
def e1_all():
    fig, axes = plt.subplots(1, 2, figsize=(8.6, 3.3), sharey=True)
    out = {}
    for ax, tag in zip(axes, MODELS):
        df = L("E1", tag)
        if df.empty:
            continue
        groups = [("humaneval+", "HumanEval+"), ("ds1000", "DS-1000"), (None, "All")]
        w = 0.26
        for gi, (src, gname) in enumerate(groups):
            d = df if src is None else df[df.source == src]
            for wi, wf in enumerate("ABC"):
                s = d[d.workflow == wf].passed
                v, ci = rate_ci(s)
                x = gi + (wi - 1) * w
                ax.bar(x, v, w * 0.92, color=COL[wf], edgecolor="#f7f7f5", linewidth=1.5, zorder=2)
                ax.errorbar(x, v, yerr=[[v - ci[0]], [ci[1] - v]], fmt="none", ecolor=INK2,
                            elinewidth=0.9, capsize=2, zorder=3)
                ax.text(x, ci[1] + 0.015, f"{v*100:.0f}", ha="center", va="bottom", fontsize=8.5, color=INK)
        ax.set_xticks(range(3), [g[1] for g in groups])
        ax.set_ylim(0, 1.08)
        ax.yaxis.set_major_formatter(plt.FuncFormatter(lambda v, _: f"{v:.0%}"))
        title(ax, tag)
        out[tag] = {
            "pass": {wf: {src or "all": float((df if src is None else df[df.source == src])
                                              .query("workflow == @wf").passed.mean())
                          for src, _ in groups} for wf in "ABC"},
            "tests": {f"{b} vs {a}": paired(df, "workflow", a, b) for a, b in (("A", "B"), ("A", "C"), ("B", "C"))},
        }
    axes[0].set_ylabel("tests passed (pass@1)")
    fig.legend(handles=[Patch(color=COL[w], label=LABEL[w].replace("\n", " ")) for w in "ABC"],
               loc="upper center", ncol=3, bbox_to_anchor=(0.5, 1.04), fontsize=9.5)
    fig.tight_layout(rect=(0, 0, 1, 0.94))
    save(fig, "m_e1_pass")
    OUT["E1"] = out


def e1_review():
    """Did the review step fix a failing draft or break a passing one? + share of 'No issues'."""
    fig, axes = plt.subplots(1, 2, figsize=(8.6, 2.6), sharey=True, sharex=True)
    out = {}
    for ax, tag in zip(axes, MODELS):
        df = L("E1", tag)
        if df.empty:
            continue
        c = df[df.workflow == "C"]
        fixed = int((~c.draft_passed & c.passed).sum())
        broke = int((c.draft_passed & ~c.passed).sum())
        rev = [v for r in c.reviews for v in r.values()]
        noiss = float(np.mean(["no issues" in v.lower() for v in rev]))
        allno = float(np.mean([all("no issues" in v.lower() for v in r.values()) for r in c.reviews]))
        out[tag] = dict(fixed=fixed, broke=broke, n=len(c), no_issues=noiss, all_no_issues=allno)
        ax.barh([1, 0], [fixed, broke], color=[COL["C"], "#e34948"], height=0.55, zorder=2)
        for y, v, t in ((1, fixed, "wrong draft fixed"), (0, broke, "correct draft broken")):
            ax.text(v + 0.3, y, f"{v}", va="center", fontsize=11, fontweight="bold", color=INK)
        ax.set_yticks([1, 0], ["wrong draft\nfixed", "correct draft\nbroken"])
        ax.grid(axis="x", color="#e4e3df"); ax.grid(axis="y", visible=False)
        ax.set_xlabel(f"tasks (of {len(c)} task-runs)")
        ax.xaxis.set_major_locator(plt.MaxNLocator(integer=True))
        title(ax, tag, f"\n{noiss:.0%} of reviews say “No issues”")
    fig.tight_layout()
    save(fig, "m_e1_review")
    OUT["E1_review"] = out


def cost_row(df):
    d = df.copy()
    d["usd"] = [price(m, i, o) for m, i, o in zip(d.model, d.in_tokens, d.out_tokens)]
    return d


def e1_cost_repro():
    fig, axes = plt.subplots(1, 3, figsize=(9.4, 3.1), gridspec_kw={"width_ratios": [1, 1, 1.15]})
    out = {}
    for ax, tag in zip(axes[:2], MODELS):
        df = L("E1", tag)
        if df.empty:
            continue
        df = cost_row(df)
        g = df.groupby("workflow")[["in_tokens", "out_tokens", "seconds", "usd", "n_calls"]].mean()
        out[tag] = {wf: {k: float(v) for k, v in g.loc[wf].items()} for wf in "ABC"}
        x = np.arange(3)
        ax.bar(x, g.loc[list("ABC"), "in_tokens"], 0.62, color=[COL[w] for w in "ABC"], alpha=0.45,
               edgecolor="#f7f7f5", linewidth=1.5, label="input", zorder=2)
        ax.bar(x, g.loc[list("ABC"), "out_tokens"], 0.62, bottom=g.loc[list("ABC"), "in_tokens"],
               color=[COL[w] for w in "ABC"], edgecolor="#f7f7f5", linewidth=1.5, label="output", zorder=2)
        for xi, wf in enumerate("ABC"):
            tot = g.loc[wf, "in_tokens"] + g.loc[wf, "out_tokens"]
            sub = f"{tot/1000:.1f}k tok\n{g.loc[wf,'seconds']:.0f} s"
            if tag != "local":
                sub += f"\n${g.loc[wf,'usd']*100:.2f}/100"
            ax.text(xi, tot * 1.02, sub, ha="center", va="bottom", fontsize=8, color=INK)
        ax.set_xticks(x, list("ABC"))
        ax.set_ylim(0, (g.in_tokens + g.out_tokens).max() * 1.45)
        ax.yaxis.set_major_formatter(plt.FuncFormatter(lambda v, _: f"{v/1000:.0f}k"))
        ax.set_title(MODELS[tag].split(" (")[0], fontsize=10, loc="left", fontweight="bold")
    axes[0].set_ylabel("tokens per task\n(light = input, dark = output)")
    # reproducibility: same pass/fail in both runs
    ax = axes[2]
    w = 0.38
    rep = {}
    for mi, tag in enumerate(MODELS):
        df = L("E1", tag)
        if df.empty:
            continue
        p = df.pivot_table(index=["task_id", "workflow"], columns="seed", values="passed", aggfunc="first").dropna()
        agree = (p[0] == p[1]).groupby("workflow").mean()
        rep[tag] = {k: float(v) for k, v in agree.items()}
        for wi, wf in enumerate("ABC"):
            x = wi + (mi - 0.5) * w
            ax.bar(x, agree[wf], w * 0.9, color=COL[wf], alpha=1 if mi else 0.45, edgecolor="#f7f7f5",
                   linewidth=1.5, zorder=2, hatch=None)
            ax.text(x, agree[wf] + 0.01, f"{agree[wf]*100:.0f}", ha="center", va="bottom", fontsize=8)
    ax.set_xticks(range(3), list("ABC"))
    ax.set_ylim(0.5, 1.05)
    ax.yaxis.set_major_formatter(plt.FuncFormatter(lambda v, _: f"{v:.0%}"))
    ax.set_title("same pass/fail in both runs\n(light = 7B, dark = Muse)", fontsize=10, loc="left",
                 fontweight="bold")
    fig.tight_layout()
    save(fig, "m_e1_cost")
    OUT["E1_cost"] = out
    OUT["E1_repro"] = rep


# ----------------------------------------------------------------------------- E2, E4, E5
def e2():
    fig, axes = panels(2, 8.6, 3.0)
    out = {}
    for ax, tag in zip(axes, MODELS):
        e1, e2 = L("E1", tag), L("E2", tag)
        if e2.empty:
            continue
        d = pd.concat([e1[e1.seed == 0].assign(cond="none"), e2.assign(cond="ctx")])
        w = 0.38
        o = {}
        for wi, wf in enumerate("ABC"):
            dd = d[d.workflow == wf]
            t = paired(dd, "cond", "none", "ctx")
            for ci, cond in enumerate(("none", "ctx")):
                v = dd[dd.cond == cond].passed.mean()
                x = wi + (ci - 0.5) * w
                b = ax.bar(x, v, w * 0.92, color=COL[wf], edgecolor="#f7f7f5", linewidth=1.5, zorder=2)
                if cond == "ctx":
                    b[0].set_hatch("////")
                ax.text(x, v + 0.015, f"{v*100:.0f}", ha="center", va="bottom", fontsize=8.5)
            tin = dd.groupby("cond").in_tokens.mean()
            o[wf] = dict(t, in_none=float(tin["none"]), in_ctx=float(tin["ctx"]))
        out[tag] = o
        ax.set_xticks(range(3), list("ABC"))
        ax.set_ylim(0, 1.05)
        ax.yaxis.set_major_formatter(plt.FuncFormatter(lambda v, _: f"{v:.0%}"))
        title(ax, tag)
    axes[0].set_ylabel("tests passed")
    fig.legend(handles=[Patch(facecolor=INK2, label="no extra context"),
                        Patch(facecolor=INK2, hatch="////", label="+4k tokens unrelated code")],
               loc="upper center", ncol=2, bbox_to_anchor=(0.5, 1.03), fontsize=9.5)
    fig.tight_layout(rect=(0, 0, 1, 0.93))
    save(fig, "m_e2")
    OUT["E2"] = out


def e4():
    fig, axes = panels(2, 8.6, 2.9)
    out = {}
    conds = ["none", "relevant", "irrelevant"]
    for ax, tag in zip(axes, MODELS):
        df = L("E4", tag)
        if df.empty:
            continue
        vals, cis = zip(*(rate_ci(df[df.background == c].passed) for c in conds))
        bars(ax, conds, vals, cis, colors=[COL["A"]] * 3, hatches={"irrelevant": "////"},
             labels=["no docs", "relevant docs\n(oracle)", "irrelevant docs\n(same length)"])
        out[tag] = {"pass": dict(zip(conds, map(float, vals))),
                    "relevant vs none": paired(df, "background", "none", "relevant", unit=("task_id",)),
                    "irrelevant vs none": paired(df, "background", "none", "irrelevant", unit=("task_id",))}
        title(ax, tag)
        ax.yaxis.set_major_formatter(plt.FuncFormatter(lambda v, _: f"{v:.0%}"))
    axes[0].set_ylabel("tests passed (90 DS-1000)")
    fig.tight_layout()
    save(fig, "m_e4")
    OUT["E4"] = out


def e5():
    fig, axes = panels(2, 8.6, 2.9)
    out = {}
    for ax, tag in zip(axes, MODELS):
        e1, e5 = L("E1", tag), L("E5", tag)
        if e5.empty:
            continue
        c = e1[e1.workflow == "C"].copy()
        allno = c.reviews.apply(lambda r: all("no issues" in v.lower() for v in r.values()))
        a = e1[e1.workflow == "A"].set_index(["task_id", "seed"]).passed
        skip = c.assign(workflow="C_skip")
        skip["passed"] = np.where(allno, a.reindex(list(zip(c.task_id, c.seed))).values, c.passed)
        d = pd.concat([e1[e1.workflow.isin(["A", "C"])], skip, e5])
        names = ["A", "C", "C_skip", "C_fixed"]
        vals, cis = zip(*(rate_ci(d[d.workflow == n].passed) for n in names))
        bars(ax, names, vals, cis)
        out[tag] = {"pass": dict(zip(names, map(float, vals))),
                    "C_skip vs C": paired(d, "workflow", "C", "C_skip"),
                    "C_fixed vs C": paired(d, "workflow", "C", "C_fixed"),
                    "C_fixed vs A": paired(d, "workflow", "A", "C_fixed")}
        title(ax, tag)
        ax.yaxis.set_major_formatter(plt.FuncFormatter(lambda v, _: f"{v:.0%}"))
    axes[0].set_ylabel("tests passed")
    fig.tight_layout()
    save(fig, "m_e5")
    OUT["E5"] = out


# ----------------------------------------------------------------------------- recommendations
def all_workflows(tag):
    """One frame with every workflow variant on the E1 tasks (2 runs)."""
    e1, e5, e6 = L("E1", tag), L("E5", tag), L("E6", tag)
    if e6.empty:
        return pd.DataFrame()
    c = e1[e1.workflow == "C"].copy()
    allno = c.reviews.apply(lambda r: all("no issues" in v.lower() for v in r.values()))
    a = e1[e1.workflow == "A"].set_index(["task_id", "seed"])
    skip = c.assign(workflow="C_skip")
    idx = list(zip(c.task_id, c.seed))
    # skip rule: pass/fail of the draft (= A) when all reviewers say "No issues"; cost = C minus
    # the synthesis call. E5 re-ran that call on identical inputs, so its size is our estimate.
    skip["passed"] = np.where(allno, a.reindex(idx).passed.values, c.passed)
    skip["n_calls"] = np.where(allno, 5, 6)
    if not e5.empty:
        s5 = e5.set_index(["task_id", "seed"]).reindex(idx)
        for col, src in (("in_tokens", "synth_in_tokens"), ("out_tokens", "synth_out_tokens"),
                         ("seconds", "seconds")):
            skip[col] = np.where(allno, c[col].values - s5[src].fillna(0).values, c[col])
        # C_fixed: same draft + reviews as C, then the new synthesis call (≈ same size as the old one)
        cc = c.set_index(["task_id", "seed"])
        e5 = e5.copy()
        last = cc.reindex(list(zip(e5.task_id, e5.seed)))
        for col in ("in_tokens", "out_tokens", "seconds"):
            e5[col] = last[col].values
        e5["n_calls"] = 6
    d = pd.concat([e1, skip, e5, e6], ignore_index=True)
    keys = set(zip(e6.task_id, e6.seed))          # compare on the task-runs every variant has
    if not e5.empty:
        keys &= set(zip(e5.task_id, e5.seed))
    d = d[[k in keys for k in zip(d.task_id, d.seed)]]
    return cost_row(d)


def r1():
    """Ground the review in execution: A vs C (self-review) vs D (run examples + fix)."""
    fig, axes = plt.subplots(1, 3, figsize=(9.6, 3.0), gridspec_kw={"width_ratios": [1, 1, 1.15]})
    out = {}
    for ax, tag in zip(axes[:2], MODELS):
        d = all_workflows(tag)
        if d.empty:
            continue
        names = ["A", "C", "D"]
        vals, cis = zip(*(rate_ci(d[d.workflow == n].passed) for n in names))
        bars(ax, names, vals, cis, ylim=1.0, labels=["A\nbaseline", "C\nself-review", "D\nexecution"], tick_fs=7.5)
        ax.yaxis.set_major_formatter(plt.FuncFormatter(lambda v, _: f"{v:.0%}"))
        ax.set_title(MODELS[tag].split(" (")[0], fontsize=10, loc="left", fontweight="bold")
        e6 = d[d.workflow == "D"].copy()
        e6["draft_check_passed"] = e6.draft_check_passed.astype(bool)
        a = d[d.workflow == "A"].set_index(["task_id", "seed"]).passed
        ap = a.reindex(list(zip(e6.task_id, e6.seed))).values.astype(bool)
        out[tag] = {"pass": dict(zip(names, map(float, vals))),
                    "D vs A": paired(d, "workflow", "A", "D"), "D vs C": paired(d, "workflow", "C", "D"),
                    "D_fixed": int((~ap & e6.passed.values).sum()), "D_broke": int((ap & ~e6.passed.values).sum()),
                    "escalated": float((e6.rounds > 0).mean()),
                    "draft_check_pass_given_hidden_pass": float(e6.draft_check_passed[ap].mean()),
                    "draft_check_fail_given_hidden_fail": float((~e6.draft_check_passed[~ap]).mean())}
        c = d[d.workflow == "C"]
        out[tag]["C_fixed"] = int((~c.draft_passed & c.passed).sum())
        out[tag]["C_broke"] = int((c.draft_passed & ~c.passed).sum())
    axes[0].set_ylabel("tests passed")
    # fixed vs broken by the feedback source
    ax = axes[2]
    ys, labels = [], []
    y = 0
    for tag in MODELS:
        if tag not in out:
            continue
        for wf, src in (("C", "self-review"), ("D", "execution")):
            f, b = out[tag][f"{wf}_fixed"], out[tag][f"{wf}_broke"]
            ax.barh(y, f, 0.6, color=COL[wf], zorder=2)
            ax.barh(y, -b, 0.6, color=COL[wf], zorder=2, hatch="////")
            ax.text(f + 0.4, y, f"+{f}" if f else "0", va="center", fontsize=9, fontweight="bold")
            ax.text(-b - 0.4, y, (f"−{b}" if b else "0"), va="center", ha="right", fontsize=9, fontweight="bold")
            labels.append(f"{'7B' if tag == 'local' else 'Muse'}: {wf} {src}")
            ys.append(y)
            y -= 1
        y -= 0.4
    ax.axvline(0, color=INK2, lw=1)
    ax.set_yticks(ys, labels, fontsize=8.5)
    lim = max(max(o["C_broke"], o["D_broke"], o["C_fixed"], o["D_fixed"]) for o in out.values()) + 5
    ax.set_xlim(-lim, lim)
    ax.grid(axis="x", color="#e4e3df"); ax.grid(axis="y", visible=False)
    ax.set_xlabel("← correct drafts broken  |  wrong drafts fixed →", fontsize=9)
    ax.set_title("what the feedback step did", fontsize=10, loc="left", fontweight="bold")
    fig.tight_layout()
    save(fig, "r1_grounded")
    OUT["R1"] = out


def r2():
    fig, axes = panels(2, 8.6, 2.8)
    out = {}
    for ax, tag in zip(axes, MODELS):
        d = all_workflows(tag)
        if d.empty:
            continue
        names = ["A", "A_guard", "C", "C_guard"]
        vals, cis = zip(*(rate_ci(d[d.workflow == n].passed) for n in names))
        bars(ax, names, vals, cis, hatches=HATCH)
        e6 = d[d.workflow.isin(["A_guard", "C_guard"])]
        fl = e6.groupby("workflow").flagged.mean()
        ds = e6[e6.source == "ds1000"].groupby("workflow").flagged.mean()
        out[tag] = {"pass": dict(zip(names, map(float, vals))), "flagged": {k: float(v) for k, v in fl.items()},
                    "flagged_ds": {k: float(v) for k, v in ds.items()},
                    "A_guard vs A": paired(d, "workflow", "A", "A_guard"),
                    "C_guard vs C": paired(d, "workflow", "C", "C_guard"),
                    "extra_calls_per_task": {k: float(v) for k, v in fl.items()}}
        ax.set_xticks(range(len(names)), [LABEL[n] + (f"\n(flagged {fl[n]:.0%})" if n in fl else "") for n in names],
                      fontsize=8.5)
        title(ax, tag)
        ax.yaxis.set_major_formatter(plt.FuncFormatter(lambda v, _: f"{v:.0%}"))
    axes[0].set_ylabel("tests passed")
    fig.tight_layout()
    save(fig, "r2_guard")
    OUT["R2"] = out


def r3():
    """Escalate, don't default: accuracy vs cost of every workflow."""
    fig, axes = panels(2, 9.4, 2.9, sharey=False)
    out = {}
    names = ["A", "B", "C", "C_skip", "C_fixed", "A_guard", "D"]
    for ax, tag in zip(axes, MODELS):
        d = all_workflows(tag)
        if d.empty:
            continue
        d["tokens"] = d.in_tokens + d.out_tokens
        g = d[d.workflow.isin(names)].groupby("workflow").agg(
            passed=("passed", "mean"), tokens=("tokens", "mean"), seconds=("seconds", "mean"),
            usd=("usd", "mean"), calls=("n_calls", "mean"))
        out[tag] = {k: {c: float(v) for c, v in row.items()} for k, row in g.iterrows()}
        # Pareto frontier (fewer tokens, more passed)
        pts = g.sort_values("tokens")
        front, best = [], -1
        for k, r in pts.iterrows():
            if r.passed > best:
                front.append(k); best = r.passed
        ax.plot(pts.loc[front, "tokens"], pts.loc[front, "passed"], color=INK2, lw=1.2, ls="--", zorder=1)
        # label placement: (dx, dy, ha) in points, per model; identical points share one label
        same = {k for k in g.index if k != "A" and abs(g.loc[k, "tokens"] - g.loc["A", "tokens"]) < 1
                and abs(g.loc[k, "passed"] - g.loc["A", "passed"]) < 1e-9}
        off = {"A": (8, -12, "left"), "A_guard": (-8, 6, "right"), "D": (8, 5, "left"), "B": (8, -11, "left"),
               "C": (8, 5, "left"), "C_skip": (-8, 6, "right"), "C_fixed": (8, -11, "left")}
        if tag == "local":
            off.update(C_skip=(8, -12, "left"), C_fixed=(8, 4, "left"))
        else:
            off.update(B=(-8, -11, "right"), C_skip=(-8, -13, "right"), C=(8, -3, "left"),
                       C_fixed=(8, -12, "left"))
        merge_skip = (abs(g.loc["C_skip", "passed"] - g.loc["C", "passed"]) < 1e-9
                      and g.loc["C", "tokens"] / g.loc["C_skip", "tokens"] < 1.15)
        for k, r in g.iterrows():
            if k in same:
                continue
            if k == "C_skip" and merge_skip:   # drawn, but labelled together with C
                ax.scatter(r.tokens, r.passed, s=45, color="#9a9893", edgecolor="#f7f7f5", linewidth=2, zorder=3)
                continue
            hi = k in ("A", "D")
            ax.scatter(r.tokens, r.passed, s=70 if hi else 45, color=COL[k] if hi else "#9a9893",
                       edgecolor="#f7f7f5", linewidth=2, zorder=3)
            name = LABEL[k].replace("\n", " ")
            if k == "C" and merge_skip:
                name = "C and C + skip rule"
            if k == "A" and same:
                name += " = A + guard" if same == {"A_guard"} else ""
            dx, dy, ha = off[k]
            ax.annotate(f"{name}  {r.passed:.1%}".replace(".0%", "%"), (r.tokens, r.passed), xytext=(dx, dy),
                        textcoords="offset points", ha=ha, fontsize=8, color=INK if hi else INK2,
                        fontweight="bold" if hi else "normal")
        ticks = [t for t in (300, 500, 1000, 2000, 5000, 10000, 20000, 50000)
                 if g.tokens.min() / 2.6 <= t <= g.tokens.max() * 3]
        ax.set_xscale("log")
        ax.set_xlabel("tokens per task (log scale)" + ("" if tag == "local" else "; incl. reasoning"))
        lo, hi_ = g.passed.min(), g.passed.max()
        ax.set_ylim(lo - 0.06, hi_ + 0.06)
        ax.set_xlim(g.tokens.min() / (1.6 if tag == "local" else 2.6), g.tokens.max() * 3)
        ax.set_xticks(ticks, [f"{t/1000:g}k" if t >= 1000 else str(t) for t in ticks])
        ax.xaxis.set_minor_locator(plt.NullLocator())
        ax.yaxis.set_major_formatter(plt.FuncFormatter(lambda v, _: f"{v:.0%}"))
        ax.grid(axis="both", color="#e4e3df")
        title(ax, tag)
    axes[0].set_ylabel("tests passed")
    fig.tight_layout()
    save(fig, "r3_cost")
    OUT["R3"] = out


def r4():
    """Prompt length: terse (E7) vs short (E1 seed 0) vs long (E3), for B and C."""
    fig, axes = panels(2, 8.6, 3.0, sharey=True)
    out = {}
    lengths = ["terse", "short", "long"]
    for ax, tag in zip(axes, MODELS):
        e1, e3, e7 = L("E1", tag), L("E3", tag), L("E7", tag)
        if e3.empty or e7.empty:
            continue
        d = pd.concat([e1[(e1.seed == 0) & e1.workflow.isin(["B", "C"])], e3, e7])
        d = d[d.workflow.isin(["B", "C"])]
        d["tokens"] = d.in_tokens + d.out_tokens
        o, w = {}, 0.38
        for wi, wf in enumerate("BC"):
            dd = d[d.workflow == wf]
            common = set.intersection(*(set(dd[dd.length == L_].task_id) for L_ in lengths))
            dd = dd[dd.task_id.isin(common)]
            g = dd.groupby("length").agg(passed=("passed", "mean"), tokens=("tokens", "mean"),
                                         seconds=("seconds", "mean")).loc[lengths]
            for li, (L_, r) in enumerate(g.iterrows()):
                x = li + (wi - 0.5) * w
                ax.bar(x, r.passed, w * 0.92, color=COL[wf], edgecolor="#f7f7f5", linewidth=1.5, zorder=2)
                ax.text(x, r.passed + 0.015, f"{r.passed:.0%}", ha="center", va="bottom", fontsize=8.5,
                        fontweight="bold", color=INK)
                ax.text(x, -0.035, f"{r.tokens/1000:.1f}k", ha="center", va="top", fontsize=7.5, color=INK2)
            o[wf] = {"rows": {k: {c: float(v) for c, v in r.items()} for k, r in g.iterrows()},
                     "terse vs short": paired(dd, "length", "short", "terse", unit=("task_id",)),
                     "long vs short": paired(dd, "length", "short", "long", unit=("task_id",)), "n": len(common)}
        out[tag] = o
        ax.set_xticks(range(3), ["terse", "short", "long"])
        ax.tick_params(axis="x", pad=13)
        ax.set_ylim(0, 1.05)
        ax.yaxis.set_major_formatter(plt.FuncFormatter(lambda v, _: f"{v:.0%}"))
        title(ax, tag)
    axes[0].set_ylabel("tests passed (run 1)")
    fig.legend(handles=[Patch(color=COL[w], label=LABEL[w].replace("\n", " ")) for w in "BC"],
               loc="upper center", ncol=2, bbox_to_anchor=(0.5, 1.04), fontsize=9)
    fig.text(0.5, -0.01, "grey numbers under the bars: tokens per task", ha="center", fontsize=8, color=INK2)
    fig.tight_layout(rect=(0, 0.02, 1, 0.93))
    save(fig, "r4_length")
    OUT["R4"] = out


def r5():
    """Measure better: 5 runs of A and B. How often does a single run rank them wrongly?"""
    fig, axes = plt.subplots(1, 3, figsize=(9.6, 3.0), gridspec_kw={"width_ratios": [1, 1, 1.1]})
    out = {}
    for ax, tag in zip(axes[:2], MODELS):
        e1, e8 = L("E1", tag), L("E8", tag)
        if e8.empty:
            continue
        d = pd.concat([e1[e1.workflow.isin(["A", "B"])], e8[e8.workflow.isin(["A", "B"])]])
        per_seed = d.groupby("seed").task_id.nunique()          # keep only complete runs
        d = d[d.seed.isin(per_seed[per_seed == per_seed.max()].index)]
        common = d.groupby("task_id").seed.nunique()
        d = d[d.task_id.isin(common[common == common.max()].index)]
        runs = d.groupby(["seed", "workflow"]).passed.mean().unstack()
        for s, r in runs.iterrows():
            c = COL["B"] if r.B > r.A else COL["A"] if r.A > r.B else "#9a9893"   # grey = tie
            ax.plot([0, 1], [r.A, r.B], color=c, lw=1.6, alpha=0.9, zorder=2)
        ax.scatter(np.zeros(len(runs)), runs.A, color=COL["A"], s=40, zorder=3, edgecolor="#f7f7f5", lw=1.5)
        ax.scatter(np.ones(len(runs)), runs.B, color=COL["B"], s=40, zorder=3, edgecolor="#f7f7f5", lw=1.5)
        m = runs.mean()
        ax.plot([-0.12, 0.12], [m.A, m.A], color=INK, lw=2.5); ax.plot([0.88, 1.12], [m.B, m.B], color=INK, lw=2.5)
        ax.text(-0.17, m.A, f"mean\n{m.A:.0%}", ha="right", va="center", fontsize=8)
        ax.text(1.17, m.B, f"mean\n{m.B:.0%}", ha="left", va="center", fontsize=8)
        ax.set_xticks([0, 1], ["A baseline", "B checklist"])
        ax.set_xlim(-0.6, 1.6)
        span = runs.values.max() - runs.values.min()
        ax.set_ylim(runs.values.min() - max(0.05, span), runs.values.max() + max(0.05, span))
        ax.yaxis.set_major_formatter(plt.FuncFormatter(lambda v, _: f"{v:.0%}"))
        ax.set_title(MODELS[tag].split(" (")[0] + f": {len(runs)} runs", fontsize=10, loc="left", fontweight="bold")
        # every single-run comparison (run i of A vs run j of B)
        diffs = np.array([runs.B[j] - runs.A[i] for i, j in product(runs.index, runs.index)])
        true = m.B - m.A
        per_task = d.groupby(["task_id", "workflow"]).passed.mean().unstack()
        flip = d.pivot_table(index=["task_id", "workflow"], columns="seed", values="passed").std(axis=1) > 0
        # CI half-width of the A-B difference vs number of runs
        hw = []
        for k in range(1, len(runs) + 1):
            dd = d[d.seed.isin(sorted(runs.index)[:k])]
            pt = dd.groupby(["task_id", "workflow"]).passed.mean().unstack()
            hw.append(float(np.diff(ci95((pt.B - pt.A).values)).item() / 2))
        out[tag] = {"runs": {int(s): {w: float(v) for w, v in r.items()} for s, r in runs.iterrows()},
                    "mean": {w: float(v) for w, v in m.items()}, "n_tasks": int(per_task.shape[0]),
                    "single_run_wrong_sign": float(np.mean(np.sign(diffs) != np.sign(true))) if true else None,
                    "single_run_reversed": float(np.mean(np.sign(diffs) == -np.sign(true))) if true else None,
                    "single_run_tie": float(np.mean(diffs == 0)),
                    "single_run_diff_range": [float(diffs.min()), float(diffs.max())],
                    "tasks_flipping": float(flip.mean()), "ci_halfwidth_by_runs": hw}
    axes[0].set_ylabel("tests passed, per run")
    ax = axes[2]
    for tag, mk in zip(MODELS, ("o", "s")):
        if tag in out:
            hw = out[tag]["ci_halfwidth_by_runs"]
            ax.plot(range(1, len(hw) + 1), [h * 100 for h in hw], marker=mk, color=INK if tag != "local" else INK2,
                    lw=2, ms=7, mec="#f7f7f5", mew=1.5, label=MODELS[tag].split(" (")[0])
            ax.annotate(f"±{hw[-1]*100:.0f}", (len(hw), hw[-1] * 100), xytext=(6, 0), textcoords="offset points",
                        va="center", fontsize=8.5)
    ax.set_xlabel("runs averaged"); ax.set_ylabel("95% CI of B − A (± points)")
    ax.set_xticks(range(1, 6)); ax.legend(fontsize=8.5)
    ax.set_ylim(0, None)
    ax.set_title("uncertainty shrinks with runs", fontsize=10, loc="left", fontweight="bold")
    fig.tight_layout()
    save(fig, "r5_runs")
    OUT["R5"] = out


def spend():
    tot = {}
    for p in RESULTS.glob("E*__muse*.jsonl"):
        df = pd.DataFrame([json.loads(l) for l in p.open()])
        if df.empty or p.stem.startswith("E6"):   # E6 rows include the reused A/C tokens -> skip
            continue
        pre = "synth_" if p.stem.startswith("E5") else ""
        i, o = df[pre + "in_tokens"].sum(), df[pre + "out_tokens"].sum()
        tot[p.stem] = round(price("muse", i, o), 2)
    OUT["muse_usd_by_file"] = tot


if __name__ == "__main__":
    for f in (e1_all, e1_review, e1_cost_repro, e2, e4, e5, r1, r2, r3, r4, r5, spend):
        try:
            f()
            print("ok", f.__name__)
        except Exception as ex:
            import traceback; traceback.print_exc()
            print("FAILED", f.__name__, ex)
    (RESULTS / "summary_models.json").write_text(json.dumps(OUT, indent=1, default=float))
