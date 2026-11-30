"""Keep only tasks whose reference solution passes in our environment -> data/valid_ids.json"""
import json
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from benchmarks import all_tasks
from execute import run_tests

tasks = all_tasks()
def check(t):
    code = t["reference"]
    return t["id"], run_tests(t["program"](code))
with ThreadPoolExecutor(8) as ex:
    res = dict(ex.map(check, tasks))
ok = [i for i, r in res.items() if r["passed"]]
bad = {i: r["error"] for i, r in res.items() if not r["passed"]}
print(f"{len(ok)}/{len(tasks)} reference solutions pass")
for i, e in list(bad.items())[:15]: print(" FAIL", i, e)
Path(__file__).resolve().parent.parent.joinpath("data/valid_ids.json").write_text(json.dumps(sorted(ok), indent=0))
