"""Build 'background knowledge' for DS-1000 tasks (Experiment 4) -> data/background.json

For each task:
  relevant    official docstrings (summary, parameters, formulas/notes) of the library
              functions used by the reference solution -- like a researcher pasting the
              docs / formula of the right method. NOTE: this is "oracle" background: it
              points at the right tool, so it is an upper bound on what good docs can do.
  irrelevant  docstrings of other functions from the same libraries that the reference
              does NOT use, cut to the same length (controls for prompt length).
"""
import inspect
import json
import random
import re
from pathlib import Path

import numpy as np
import pandas as pd
import scipy
import scipy.stats, scipy.optimize, scipy.interpolate, scipy.integrate, scipy.spatial  # noqa
import scipy.sparse, scipy.signal, scipy.ndimage, scipy.special, scipy.linalg  # noqa

from benchmarks import _ds1000

ROOT = Path(__file__).resolve().parent.parent
NS = {"np": np, "numpy": np, "pd": pd, "pandas": pd, "scipy": scipy,
      **{m: getattr(scipy, m) for m in ["stats", "optimize", "interpolate", "integrate", "spatial",
                                        "sparse", "signal", "ndimage", "special", "linalg"]}}
METHOD_OWNERS = [pd.DataFrame, pd.Series, np.ndarray, pd.core.groupby.DataFrameGroupBy,
                 pd.Series.str, pd.Index]
SKIP = {"copy", "values", "shape", "index", "columns", "T", "astype", "tolist", "reshape", "loc", "iloc"}
PER_FUNC = 900


def resolve(code):
    found = {}
    for m in re.finditer(r"\b(np|numpy|pd|pandas|scipy|stats|optimize|interpolate|integrate|spatial|sparse|signal|ndimage|special|linalg)((?:\.\w+)+)", code):
        obj = NS[m.group(1)]
        try:
            for part in m.group(2).strip(".").split("."):
                obj = getattr(obj, part)
            if callable(obj):
                found[m.group(0)] = obj
        except AttributeError:
            pass
    for name in re.findall(r"\.(\w+)\(", code):
        if name in SKIP or name.startswith("_"):
            continue
        for owner in METHOD_OWNERS:
            if hasattr(owner, name):
                found.setdefault(f"{owner.__name__}.{name}", getattr(owner, name))
                break
    return found


def doc(name, obj):
    d = inspect.getdoc(obj) or ""
    d = re.sub(r"\n\s*(See Also|Examples)\n-+.*", "", d, flags=re.S)   # drop examples (could leak answers)
    return f"### {name}\n{d[:PER_FUNC].strip()}"


def main():
    tasks = _ds1000()
    per_task = {t["id"]: resolve(t["reference"]) for t in tasks}
    pool = {}
    for f in per_task.values():
        pool.update(f)
    out = {}
    for t in tasks:
        used = per_task[t["id"]]
        if not used:
            continue
        rel = "\n\n".join(doc(n, o) for n, o in list(used.items())[:3])
        others = [(n, o) for n, o in pool.items() if n not in used and o not in used.values()]
        random.Random(t["id"]).shuffle(others)
        irr, k = "", 0
        while len(irr) < len(rel) and k < len(others):
            irr += ("\n\n" if irr else "") + doc(*others[k])
            k += 1
        out[t["id"]] = {"functions": list(used)[:3], "relevant": rel, "irrelevant": irr[:len(rel)]}
    (ROOT / "data" / "background.json").write_text(json.dumps(out, indent=1))
    print(f"background for {len(out)}/{len(tasks)} DS-1000 tasks")


if __name__ == "__main__":
    main()
