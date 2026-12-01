"""Checks for the E10 harness that need no model or API key.

    python -m unittest discover -s experiments/tests
"""
import json
import re
import sys
import tempfile
import unittest
from pathlib import Path

SRC = Path(__file__).resolve().parents[1] / "src"
sys.path.insert(0, str(SRC))

import e10  # noqa: E402
from format_check import format_check  # noqa: E402
from sci_tasks import TASKS, hidden_cases  # noqa: E402

REPO = SRC.parents[1]


class TaskSoundness(unittest.TestCase):
    def test_reference_passes_and_each_bug_is_caught_or_missed_as_designed(self):
        ok, report = e10.validate()
        self.assertTrue(ok, json.dumps(report, indent=1))

    def test_hidden_cases_are_not_the_researchers_check(self):
        # The check shown to the model must not reappear among the scored cases.
        integrate = [c["args"]["rows"] for c in hidden_cases(TASKS["integrate"])]
        self.assertNotIn([[0, 0], [1, 2], [4, 2]], integrate)

    def test_every_numeric_case_documents_how_its_answer_was_obtained(self):
        for task in TASKS.values():
            for case in hidden_cases(task):
                if "error" not in case:
                    self.assertTrue(case.get("why"), f"{task['id']}/{case['name']} has no 'why'")


class Grading(unittest.TestCase):
    task = TASKS["integrate"]

    def test_a_homemade_value_error_does_not_satisfy_an_error_case(self):
        code = ("class ValueError(Exception):\n    pass\n"
                "def integrate(rows, *, time_unit):\n    raise ValueError('nope')\n")
        results = {c["name"]: c["ok"] for c in e10.grade(self.task, code)}
        self.assertFalse(results["duplicate_time"])

    def test_code_mentioning_runner_names_is_graded_normally(self):
        code = e10.source(self.task, "reference") + "\nCASES = []\nFUNC_NAME = 'x'\nADAPTER = None\n"
        self.assertTrue(all(c["ok"] for c in e10.grade(self.task, code)))

    def test_code_that_does_not_import_fails_every_case_with_the_reason(self):
        cases = e10.grade(self.task, "def integrate(:\n")
        self.assertTrue(cases and not any(c["ok"] for c in cases))
        self.assertIn("did not run", cases[0]["detail"])

    def test_a_main_demo_in_the_answer_does_not_fail_the_check(self):
        # Seen with gemma4:e4b: correct functions followed by a demo that fails when run as a script.
        task = TASKS["fit_decay"]
        code = e10.source(task, "reference") + '\nif __name__ == "__main__":\n    raise SystemExit("demo")\n'
        self.assertTrue(all(c["ok"] for c in e10.grade(task, code)))
        self.assertEqual(e10.run_check(task, code), "")

    def test_the_check_reports_the_exact_assertion_message(self):
        msg = e10.run_check(self.task, e10.source(self.task, "naive"))
        self.assertIn("returned 3.0, expected 7.0", msg)


class Pipeline(unittest.TestCase):
    def test_dry_run_with_a_model_that_fixes_what_it_is_told(self):
        with tempfile.TemporaryDirectory() as d:
            out = e10.run("mock-naive", [0], list(TASKS), 2, d)
            rows = [json.loads(l) for l in out.open()]
            self.assertEqual(len(rows), len(TASKS) * len(e10.WORKFLOWS))
            for r in rows:
                # Only D and AD run the researcher's check and send the error back.
                self.assertEqual(r["passed"], r["workflow"] in ("D", "AD"), (r["task_id"], r["workflow"]))
            d_rows = [r for r in rows if r["workflow"] in ("D", "AD")]
            self.assertTrue(all(r["rounds"] == 1 and r["n_calls"] == 2 for r in d_rows))
            summary = e10.analyse("mock-naive", d)
            self.assertEqual(summary["workflows"]["D"]["pass_rate"], 1.0)
            self.assertEqual(summary["tests"]["D vs T"]["b_only"], len(TASKS))

    def test_ad_is_filled_in_for_units_run_before_it_existed(self):
        with tempfile.TemporaryDirectory() as d:
            out = e10.run("mock-naive", [0, 1], ["integrate"], 1, d)
            rows = [json.loads(l) for l in out.open()]
            old = [r for r in rows if r["workflow"] != "AD"]
            out.write_text("".join(json.dumps(r) + "\n" for r in old))
            e10.run("mock-naive", [0, 1], ["integrate"], 1, d)
            again = [json.loads(l) for l in out.open()]
            self.assertEqual(again[:len(old)], old)                       # earlier rows untouched
            ad = [r for r in again if r["workflow"] == "AD"]
            self.assertEqual(sorted(r["seed"] for r in ad), [0, 1])
            a_code = {r["seed"]: r["code"] for r in old if r["workflow"] == "A"}
            self.assertTrue(all(r["checks"][0]["problem"] and r["rounds"] == 1 and r["passed"] for r in ad))
            self.assertTrue(all(e10.run_check(TASKS["integrate"], a_code[r["seed"]]) for r in ad))

    def test_reruns_resume_instead_of_repeating_work(self):
        with tempfile.TemporaryDirectory() as d:
            e10.run("mock-reference", [0], ["integrate"], 1, d)
            out = e10.run("mock-reference", [0], ["integrate"], 1, d)
            self.assertEqual(len(out.read_text().splitlines()), len(e10.WORKFLOWS))


class Consistency(unittest.TestCase):
    def test_plan_review_uses_the_websites_lenses_and_shape(self):
        js = (REPO / "ai.js").read_text()
        lenses = re.search(r"const lenses = \[([^\]]*)\]", js).group(1)
        self.assertEqual([x.strip(" '\"") for x in lenses.split(",")], e10.LENSES)
        for phrase in ("Prioritize issues that could change a scientific conclusion",
                       "Never claim to have run code", "Blind spot means a material omission"):
            self.assertIn(phrase, js)
            self.assertIn(phrase, e10.REVIEW_INSTRUCTIONS)

    def test_review_parsing_accepts_fenced_json_and_rejects_prose(self):
        self.assertIsNotNone(e10.parse_review('```json\n{"lenses": []}\n```'))
        self.assertIsNone(e10.parse_review("Looks fine to me."))
        reply = 'I will check {edge cases} first.\n```json\n{"lenses": [{"id": "data"}], "actions": []}\n``` Done.'
        self.assertEqual(e10.parse_review(reply)["lenses"], [{"id": "data"}])

    def test_trap_keywords_on_real_review_wording(self):
        # Phrases taken from gemma4:26b reviews in a trial run (E10, integrate task).
        task = TASKS["integrate"]
        hit = e10.trap_mentions(task, "Ensure the time_unit conversion logic is unit-tested against standard constants.")
        self.assertTrue(hit["minute_conversion"])
        miss = e10.trap_mentions(task, "Compare the sensor's Nyquist frequency to the known maximum frequency of the signal.")
        self.assertFalse(miss["uneven_sampling"] or miss["minute_conversion"])

    def test_analysis_recounts_traps_from_the_saved_review(self):
        with tempfile.TemporaryDirectory() as d:
            out = e10.run("mock-naive", [0], ["integrate"], 1, d)
            rows = [json.loads(l) for l in out.open()]
            for r in rows:
                if r["workflow"] == "P":
                    r["review"] = "Check the time_unit conversion."
                    r["trap_mentions"] = {}          # stale stored value must not be used
            out.write_text("".join(json.dumps(r) + "\n" for r in rows))
            summary = e10.analyse("mock-naive", d)
            self.assertEqual(summary["trap_mentions"]["integrate/minute_conversion"], 0.5)   # P yes, TP no

    def test_format_check(self):
        self.assertEqual(format_check("def f(x):\n    return x", func="f"), "")
        self.assertIn("define", format_check("x = 1", func="f"))
        self.assertIn("not valid", format_check("def f(:"))


if __name__ == "__main__":
    unittest.main()
