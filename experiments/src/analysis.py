"""Shared helpers for the analysis notebooks: loading, simple stats, plot style."""
import json
from pathlib import Path

import matplotlib
import matplotlib.pyplot as plt
import numpy as np
import pandas as pd
from scipy.stats import binomtest

ROOT = Path(__file__).resolve().parent.parent
RESULTS, FIGS = ROOT / "results", ROOT / "figures"
FIGS.mkdir(exist_ok=True)

# Validated categorical palette (first three slots are CVD-safe as a set)
WF_COLORS = {"A": "#2a78d6", "B": "#eb6834", "C": "#1baf7a"}
WF_NAMES = {"A": "A  Baseline", "B": "B  Checklist", "C": "C  Multi-perspective"}
INK, INK2, GRID = "#0b0b0b", "#52514e", "#e4e3df"

plt.rcParams.update({
    "figure.dpi": 130, "savefig.bbox": "tight", "font.size": 11,
    "axes.edgecolor": INK2, "axes.labelcolor": INK, "xtick.color": INK2, "ytick.color": INK2,
    "axes.spines.top": False, "axes.spines.right": False,
    "axes.grid": True, "axes.grid.axis": "y", "grid.color": GRID, "grid.linewidth": 0.8,
    "axes.axisbelow": True, "legend.frameon": False,
})


def load(exp, model=None):
    """All rows of one experiment as a DataFrame (model=None -> local default model)."""
    name = f"{exp}.jsonl" if model is None else f"{exp}__{model.replace(':', '-')}.jsonl"
    p = RESULTS / name
    if not p.exists():
        return pd.DataFrame()
    return pd.DataFrame([json.loads(l) for l in p.open()])


def available_models(exp):
    """Model tags that have results for this experiment ('local' + any Claude runs)."""
    tags = ["local"] if (RESULTS / f"{exp}.jsonl").exists() else []
    tags += sorted(p.stem.split("__", 1)[1] for p in RESULTS.glob(f"{exp}__*.jsonl"))
    return tags


def load_tag(exp, tag):
    return load(exp) if tag == "local" else load(exp, tag)


def ci95(x, n_boot=2000, seed=0):
    """Bootstrap 95% CI of a mean (over tasks)."""
    x = np.asarray(x, float)
    rng = np.random.default_rng(seed)
    means = rng.choice(x, (n_boot, len(x))).mean(1)
    return np.percentile(means, [2.5, 97.5])


def paired(df, cond_col, a, b, unit=("task_id", "seed")):
    """Paired comparison of pass/fail between two conditions on the same tasks.
    Returns counts of b-wins / a-wins and an exact McNemar (binomial) p-value."""
    p = df.pivot_table(index=list(unit), columns=cond_col, values="passed", aggfunc="first").dropna()
    pa, pb = p[a].astype(bool), p[b].astype(bool)
    b_wins, a_wins = int((pb & ~pa).sum()), int((pa & ~pb).sum())
    pval = binomtest(b_wins, b_wins + a_wins).pvalue if b_wins + a_wins else 1.0
    return dict(n=len(p), rate_a=pa.mean(), rate_b=pb.mean(), b_only=b_wins, a_only=a_wins, p=pval)


def bar_labels(ax, bars, fmt="{:.0%}", dy=0.012, inside=False):
    """Value labels; inside=True puts them inside the bar top (use when error bars are drawn)."""
    for r in bars:
        h = r.get_height()
        if inside and h > 0.12:
            rgb = matplotlib.colors.to_rgb(r.get_facecolor())
            light = 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2] > 0.55
            ax.text(r.get_x() + r.get_width() / 2, h - 0.02, fmt.format(h), ha="center", va="top",
                    fontsize=9, color=INK if light else "white", fontweight="bold")
        elif inside:  # short bar: put the label beside the error bar, not on it
            ax.text(r.get_x() + r.get_width() * 0.58, h + dy, fmt.format(h), ha="left", va="bottom",
                    fontsize=9, color=INK)
        else:
            ax.text(r.get_x() + r.get_width() / 2, h + dy, fmt.format(h), ha="center", va="bottom",
                    fontsize=9, color=INK)


def save(fig, name):
    fig.savefig(FIGS / f"{name}.pdf")
    fig.savefig(FIGS / f"{name}.png")
