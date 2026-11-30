"""Load benchmark tasks into one common format.

Each task is a dict:
    id        unique task id
    source    "humaneval+" or "ds1000"
    prompt    text shown to the model
    program   function(code: str) -> str, a full Python program that runs the tests
"""
import json
import random
import re
from pathlib import Path

DATA = Path(__file__).resolve().parent.parent / "data" / "raw"

FORMAT_HE = (
    "Write the complete Python function (including the `def` line and any imports). "
    "Return the final code in a single ```python block."
)
FORMAT_DS = (
    "Write only the code that goes after BEGIN SOLUTION. The variables defined in the "
    "code above already exist: do not redefine them or create example data. "
    "Store the answer in the variable named in the problem. "
    "Return the final code in a single ```python block."
)


def _humaneval_plus():
    tasks = []
    for line in open(DATA / "humanevalplus" / "test.jsonl"):
        r = json.loads(line)
        imports = "\n".join(l for l in r["prompt"].splitlines()
                            if l.startswith(("import ", "from ")))

        def program(code, r=r, imports=imports):
            return f"{imports}\n\n{code}\n\n{r['test']}\n\ncheck({r['entry_point']})\n"

        tasks.append(dict(id=r["task_id"], source="humaneval+",
                          prompt=f"Complete this Python function:\n\n```python\n{r['prompt']}```\n\n{FORMAT_HE}",
                          program=program, reference=r["prompt"] + r["canonical_solution"]))
    return tasks


def _ds1000(libraries=("Numpy", "Scipy", "Pandas")):
    tasks = []
    for line in open(DATA / "ds1000" / "test.jsonl"):
        r = json.loads(line)
        m = r["metadata"]
        if m["library"] not in libraries or m["perturbation_type"] != "Origin":
            continue
        if "def f(" in r["prompt"]:          # skip function-body style problems
            continue

        def program(code, r=r):
            return (f"{r['code_context']}\n\n"
                    f"solution = {code!r}\n"
                    f"test_execution(solution)\n"
                    + ("test_string(solution)\n" if "def test_string" in r["code_context"] else ""))

        text = r["prompt"].replace("<code>", "```python").replace("</code>", "```")
        text = re.sub(r"BEGIN SOLUTION\s*```python\s*$", "BEGIN SOLUTION", text.strip())
        tasks.append(dict(id=f"DS/{m['library']}/{m['problem_id']}", source="ds1000",
                          prompt=f"{text}\n\n{FORMAT_DS}", program=program,
                          reference=r["reference_code"]))
    return tasks


def load_tasks(n_per_source=50, seed=0, valid_ids=None):
    """Fixed random sample of tasks from each benchmark.

    valid_ids: optional set of ids whose reference solution passes in our environment.
    """
    rng = random.Random(seed)
    out = []
    for tasks in (_humaneval_plus(), _ds1000()):
        if valid_ids is not None:
            tasks = [t for t in tasks if t["id"] in valid_ids]
        out += rng.sample(tasks, min(n_per_source, len(tasks)))
    return out


def all_tasks():
    return _humaneval_plus() + _ds1000()
