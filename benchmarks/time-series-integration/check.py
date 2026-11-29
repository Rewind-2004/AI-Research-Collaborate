"""Evaluate an integration candidate against independently specified cases."""

import argparse
import importlib.util
import json
import math
from numbers import Real
from pathlib import Path


HERE = Path(__file__).resolve().parent
TOLERANCE = 1e-9


def load_candidate(path):
    spec = importlib.util.spec_from_file_location('candidate', path)
    if spec is None or spec.loader is None:
        raise ValueError(f'Cannot load a Python module from {path}')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module.integrate


def evaluate(integrate, case):
    name = case['name']
    expected_error = case.get('error')
    special = {'NaN': math.nan, 'Infinity': math.inf, '-Infinity': -math.inf}
    rows = [[special[value] if isinstance(value, str) else value for value in row]
            for row in case['rows']]
    try:
        actual = integrate(rows, time_unit=case['time_unit'])
    except Exception as error:
        if expected_error == 'ValueError' and isinstance(error, ValueError):
            return True, f'{name}: raised {expected_error}'
        return False, f'{name}: unexpected {type(error).__name__}: {error}'

    if expected_error:
        return False, f'{name}: expected {expected_error}, got {actual!r}'
    expected = case['expected']
    if not isinstance(actual, Real) or isinstance(actual, bool) or not math.isclose(actual, expected, rel_tol=0, abs_tol=TOLERANCE):
        return False, f'{name}: expected {expected}, got {actual!r}'
    return True, f'{name}: {actual} V·s'


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--candidate', type=Path, default=HERE / 'integrate.py')
    parser.add_argument('--fixtures', type=Path, default=HERE / 'cases.json')
    args = parser.parse_args()
    try:
        integrate = load_candidate(args.candidate)
        cases = json.loads(args.fixtures.read_text(encoding='utf-8'))
    except (OSError, ImportError, ValueError, AttributeError, SyntaxError) as error:
        parser.exit(2, f'Could not load evaluator inputs: {error}\n')
    if not cases:
        parser.exit(2, 'The evaluator needs at least one case.\n')
    passed = 0
    for case in cases:
        ok, detail = evaluate(integrate, case)
        passed += ok
        print(f'{"PASS" if ok else "FAIL"} {detail}')
    print(f'{passed}/{len(cases)} cases passed')
    return 0 if passed == len(cases) else 1


if __name__ == '__main__':
    raise SystemExit(main())
