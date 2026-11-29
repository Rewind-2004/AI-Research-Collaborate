"""Regression tests for grading candidate results and interpreting JSON fixtures."""

import json
import math
import unittest

from check import HERE, evaluate


class EvaluatorTests(unittest.TestCase):
    def setUp(self):
        self.cases = json.loads((HERE / 'cases.json').read_text(encoding='utf-8'))

    def test_value_error_subclasses_satisfy_error_cases(self):
        class InvalidSamples(ValueError):
            pass

        def candidate(rows, *, time_unit):
            raise InvalidSamples()

        case = next(case for case in self.cases if case['name'] == 'one_sample')
        self.assertTrue(evaluate(candidate, case)[0])

    def test_an_unrelated_exception_named_value_error_does_not_pass(self):
        impostor = type('ValueError', (Exception,), {})

        def candidate(rows, *, time_unit):
            raise impostor()

        case = next(case for case in self.cases if case['name'] == 'one_sample')
        self.assertFalse(evaluate(candidate, case)[0])

    def test_public_cases_exercise_nonfinite_floats_in_both_columns(self):
        seen = set()

        def check_inputs(rows, *, time_unit):
            for row in rows:
                for column, value in enumerate(row):
                    if isinstance(value, float) and not math.isfinite(value):
                        seen.add((column, str(value)))
                        raise ValueError('Non-finite measurement')

        for case in self.cases:
            if any(isinstance(value, str) for row in case['rows'] for value in row):
                with self.subTest(case=case['name']):
                    self.assertTrue(evaluate(check_inputs, case)[0])
        self.assertEqual(seen, {(i, value) for i in (0, 1) for value in ('nan', 'inf', '-inf')})

    def test_candidate_treating_unsupported_units_as_seconds_fails(self):
        bad_units = [case for case in self.cases if case['time_unit'] not in ('s', 'min')]
        self.assertTrue(bad_units)
        for case in bad_units:
            self.assertFalse(evaluate(lambda rows, *, time_unit: 1.0, case)[0])


if __name__ == '__main__':
    unittest.main()
