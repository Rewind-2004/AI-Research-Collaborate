"""Test harness that runs inside Pyodide (Python compiled to WebAssembly, in a Web Worker).

The page calls these functions through the worker:
  rc_inspect(code)                  -> JSON: syntax errors and top-level function signatures
  rc_load(code, tests, files)       -> JSON: writes the files, imports the code, collects test_* functions
  rc_run_one(name)                  -> JSON: runs one collected test and classifies the outcome
  rc_run_script(code)               -> JSON: runs a whole script and captures output
  rc_dispatch(op, payload_json)     -> JSON: the single entry point the worker and the Node tests use;
                                       it also covers planted mistakes (mutants) and version comparison

One test runs per call so the page can stop a test that hangs (by ending the worker)
and still report the others.
"""
import ast
import contextlib
import copy
import functools
import importlib
import io
import json
import math
import os
import re
import sys
import time
import traceback
import types

WORK = "/work"
PROJECT = "/project"
SOLUTION = "solution"
_state = {"tests": {}, "order": [], "load_error": None}


# ---------- helpers available to every test ----------

def _plain(value):
    """Turn numpy arrays, pandas objects and tuples into plain Python for comparison."""
    if hasattr(value, "columns") and hasattr(value, "to_dict"):  # a pandas DataFrame
        try:
            return {str(k): _plain(v) for k, v in value.to_dict("list").items()}
        except Exception:
            pass
    if hasattr(value, "tolist") and not isinstance(value, (str, bytes)):
        try:
            return value.tolist()
        except Exception:
            pass
    if isinstance(value, tuple):
        return [_plain(v) for v in value]
    if isinstance(value, list):
        return [_plain(v) for v in value]
    if isinstance(value, dict):
        return {k: _plain(v) for k, v in value.items()}
    return value


def _short(value, limit=300):
    text = repr(value)
    return text if len(text) <= limit else text[:limit] + "..."


# ---------- what a failure is about ----------
# A test like check_close(range_30, range_60) compares two results of the code with each other: there
# is no expected number in it, so "got X, expected Y" would be misleading (Y came from the code too,
# and a checker would "recompute" it and call the test wrong). Values the code under test returns
# during a test are remembered by identity, so such comparisons are reported as a relation.

def _remember(value):
    if value is None or isinstance(value, (bool, int, str, bytes)):
        return  # small ints and strings are shared objects; identity says nothing about them
    _state.setdefault("returned", {})[id(value)] = value  # keeping the object keeps its id unique
    if isinstance(value, (tuple, list)) and len(value) <= 50:
        for item in value:
            _remember(item)


def _from_code(value):
    return value is not None and id(value) in _state.get("returned", {}) and _state["returned"][id(value)] is value


def _watch(function):
    @functools.wraps(function)
    def watched(*args, **kwargs):
        result = function(*args, **kwargs)
        _remember(result)
        return result
    return watched


def _relation(problem):
    """Reword "got X, expected Y" for a comparison of two results of the code."""
    _state["relation"] = True
    text = re.sub(r"got (.+?), expected (.+?)( \(relative tolerance|$)", r"two results of the code that should agree differ: \1 vs \2\3", problem, count=1)
    return text


def _near_zero(a, b):
    """Expected exactly 0, got a tiny number: often floating-point rounding (sin(pi) is 1.2e-16)."""
    try:
        x, y = float(a), float(b)
    except (TypeError, ValueError):
        return False
    return y == 0.0 and x != 0.0 and abs(x) < 1e-9


NEAR_ZERO_HINT = (" (exactly 0 was expected; a result this small can be floating-point rounding, for example"
                  " math.sin(math.pi) is 1.2e-16, so the check may need an absolute tolerance)")


def _fail(problem, label, expected_obj):
    if _from_code(expected_obj):
        problem = _relation(problem)
    if NEAR_ZERO_HINT in problem:
        _state["near_zero"] = True
    raise AssertionError((label + ": " if label else "") + problem)


def _close(a, b, rel, abs_tol, path):
    if isinstance(a, dict) and isinstance(b, dict):
        if set(a) != set(b):
            return f"{path}keys {sorted(map(str, a))} differ from expected {sorted(map(str, b))}"
        for key in b:
            problem = _close(a[key], b[key], rel, abs_tol, f"{path}[{key!r}] ")
            if problem:
                return problem
        return None
    if isinstance(a, list) and isinstance(b, list):
        if len(a) != len(b):
            return f"{path}length {len(a)}, expected {len(b)}"
        for i, (x, y) in enumerate(zip(a, b)):
            problem = _close(x, y, rel, abs_tol, f"{path}[{i}] ")
            if problem:
                return problem
        return None
    if isinstance(a, bool) or isinstance(b, bool) or isinstance(a, str) or isinstance(b, str) or a is None or b is None:
        return None if a == b else f"{path}got {_short(a)}, expected {_short(b)}"
    try:
        x, y = float(a), float(b)
    except (TypeError, ValueError):
        return None if a == b else f"{path}got {_short(a)}, expected {_short(b)}"
    if math.isnan(x) and math.isnan(y):
        return None
    if math.isinf(x) or math.isinf(y):
        return None if x == y else f"{path}got {x!r}, expected {y!r}"
    if math.isclose(x, y, rel_tol=rel, abs_tol=abs_tol):
        return None
    hint = NEAR_ZERO_HINT if abs_tol == 0 and _near_zero(x, y) else ""
    return f"{path}got {x!r}, expected {y!r} (relative tolerance {rel:g}, absolute {abs_tol:g}){hint}"


def check_close(actual, expected, rel=1e-6, abs=0.0, label=""):
    """Assert two numbers, sequences or dicts match within a tolerance; the message shows both values."""
    problem = _close(_plain(actual), _plain(expected), rel, abs, "")
    if problem:
        _fail(problem, label, expected)


def _rounding_only(a, b):
    """True when two plain values differ only in floating-point rounding (relative 1e-12, about
    4500 units in the last place). Scientific code almost never means == on floats; a test that
    expects 3.0 and gets 3.0000000000000004 is not reporting a bug."""
    return a != b and _close(a, b, 1e-12, 0.0, "") is None


def _note(text):
    _state.setdefault("notes", []).append(text)


def check_equal(actual, expected, label=""):
    a, b = _plain(actual), _plain(expected)
    if a != b:
        if _rounding_only(a, b):
            _note(f"compared exactly; the values differ only by floating-point rounding ({_short(a)} vs {_short(b)})")
            return
        _fail(f"got {_short(a)}, expected {_short(b)}" + (NEAR_ZERO_HINT if _near_zero(a, b) else ""), label, expected)


def _assert_eq(actual, expected, message=None):
    """What `assert actual == expected` becomes in a test (see _AssertRewriter): the same check,
    but a failure shows both values, and a difference of floating-point rounding only is let through."""
    if actual == expected:  # same truth test as the original assert (a numpy array still raises as before)
        return
    approx = expected if isinstance(expected, _Approx) else actual if isinstance(actual, _Approx) else None
    if approx is not None:
        got = actual if approx is expected else expected
        raise AssertionError(message() if message else f"got {_short(_plain(got))}, expected {_short(_plain(approx.expected))} (relative tolerance {approx.rel:g}, absolute {approx.abs:g})")
    a, b = _plain(actual), _plain(expected)
    if a == b:  # equal after turning arrays and tuples into lists: only the type differs, still a failure
        raise AssertionError(message() if message else f"got {_short(actual)} ({type(actual).__name__}), expected {_short(expected)} ({type(expected).__name__})")
    if _rounding_only(a, b):
        _note(f"compared with ==; the values differ only by floating-point rounding ({_short(a)} vs {_short(b)})")
        return
    if message:
        raise AssertionError(message())
    _fail(f"got {_short(a)}, expected {_short(b)}" + (NEAR_ZERO_HINT if _near_zero(a, b) else ""), "", expected)


class _AssertRewriter(ast.NodeTransformer):
    """Rewrites `assert a == b[, msg]` into `_rc_assert_eq(a, b, lambda: msg)`, the way pytest
    rewrites asserts. Line numbers are kept, so failures still point at the test's own line."""

    def visit_Assert(self, node):
        test = node.test
        if isinstance(test, ast.Compare) and len(test.ops) == 1 and isinstance(test.ops[0], ast.Eq):
            args = [test.left, test.comparators[0]]
            if node.msg is not None:
                args.append(ast.Lambda(args=ast.arguments(posonlyargs=[], args=[], kwonlyargs=[], kw_defaults=[], defaults=[]), body=node.msg))
            call = ast.Call(func=ast.Name(id="_rc_assert_eq", ctx=ast.Load()), args=args, keywords=[])
            return ast.copy_location(ast.Expr(value=call), node)
        return node


def _compile_tests(tests):
    tree = _AssertRewriter().visit(ast.parse(tests, "tests.py"))
    return compile(ast.fix_missing_locations(tree), "tests.py", "exec")


def check_true(condition, label=""):
    if not condition:
        raise AssertionError(label or "condition was false")


def check_raises(exception_types, function=None, *args, **kwargs):
    """Called with a function, checks at once. Models often write it the pytest way as well:
    `with check_raises(ValueError):` or even `with check_raises(ValueError, f, x): pass`; both work."""
    if function is None:
        return _Raises(exception_types)
    try:
        function(*args, **kwargs)
    except exception_types:
        return contextlib.nullcontext()
    except Exception as error:  # a different error is a failure, not a pass
        raise AssertionError(f"raised {type(error).__name__}: {error}, expected {exception_types}") from None
    raise AssertionError(f"did not raise; expected {exception_types}")


class _Raises:
    """pytest.raises as a context manager (or called with a function), so tests written in pytest style run."""

    def __init__(self, expected, match=None):
        self.expected, self.match, self.value = expected, match, None

    def __enter__(self):
        return self

    def __exit__(self, kind, value, tb):
        if kind is None:
            raise AssertionError(f"did not raise; expected {self.expected}")
        if not issubclass(kind, self.expected):
            return False  # a different error propagates and fails the test
        if self.match is not None and not re.search(self.match, str(value)):
            raise AssertionError(f"raised {kind.__name__}: {value}, but the message does not match {self.match!r}")
        self.value = value
        return True


class _Approx:
    def __init__(self, expected, rel=None, abs=None):
        self.expected, self.rel, self.abs = expected, 1e-6 if rel is None else rel, 1e-12 if abs is None else abs

    def __eq__(self, actual):
        return _close(_plain(actual), _plain(self.expected), self.rel, self.abs, "") is None

    def __repr__(self):
        return f"approx({self.expected!r})"


class _Marks:
    """pytest.mark.anything(...) leaves the test unchanged (parametrized tests then fail to load and are reported)."""

    def __getattr__(self, name):
        def mark(*args, **kwargs):
            if len(args) == 1 and callable(args[0]) and not kwargs:
                return args[0]
            return lambda function: function
        return mark


class _PytestShim(types.ModuleType):
    """The parts of pytest that AI-written tests use most. Models often write pytest.raises or
    pytest.approx even when asked to use the check_* helpers; without this those tests could not run."""

    def __init__(self):
        super().__init__("pytest")
        self.mark = _Marks()

    @staticmethod
    def raises(expected, *args, match=None, **kwargs):
        if args:  # pytest.raises(Error, function, *args)
            with _Raises(expected, match):
                args[0](*args[1:], **kwargs)
            return None
        return _Raises(expected, match)

    @staticmethod
    def approx(expected, rel=None, abs=None):
        return _Approx(expected, rel, abs)

    @staticmethod
    def fail(message=""):
        raise AssertionError(message or "pytest.fail")


PYTEST = _PytestShim()

HELPERS = {"check_close": check_close, "check_equal": check_equal,
           "check_true": check_true, "check_raises": check_raises, "pytest": PYTEST}


# ---------- inspection ----------

def rc_inspect(code):
    try:
        tree = ast.parse(code)
    except SyntaxError as error:
        return json.dumps({"ok": False, "error": {"line": error.lineno, "message": error.msg,
                                                   "text": (error.text or "").rstrip()}})
    functions, calls = [], []
    for node in tree.body:
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            signature = f"def {node.name}({ast.unparse(node.args)})"
            if node.returns is not None:
                signature += f" -> {ast.unparse(node.returns)}"
            functions.append({"name": node.name, "signature": signature, "line": node.lineno,
                              "doc": (ast.get_docstring(node) or "").split("\n")[0][:200]})
        elif isinstance(node, ast.ClassDef):
            functions.append({"name": node.name, "signature": f"class {node.name}", "line": node.lineno, "doc": ""})
        elif isinstance(node, ast.Expr) and isinstance(node.value, ast.Call):
            calls.append({"line": node.lineno, "text": ast.unparse(node)[:120]})
        elif isinstance(node, ast.If) and "__main__" in ast.unparse(node.test):
            pass
    return json.dumps({"ok": True, "functions": functions, "top_level_calls": calls})


# ---------- running ----------

def _write_files(files):
    for path, text in (files or {}).items():
        clean = os.path.normpath(path).lstrip("/")
        if clean.startswith(".."):
            continue
        target = os.path.join(PROJECT, clean)
        os.makedirs(os.path.dirname(target), exist_ok=True)
        with open(target, "w", encoding="utf-8") as handle:
            handle.write(text)


def _kind(name):
    for kind in ("known", "hand", "scale", "property", "edge", "finding"):
        if name.startswith("test_" + kind):
            return kind
    return "other"


def _where(tb):
    frames = traceback.extract_tb(tb)
    for frame in reversed(frames):
        base = os.path.basename(frame.filename)
        if base == SOLUTION + ".py" or frame.filename.startswith(PROJECT):
            return "code", frame.lineno
        if base == "tests.py":
            return "test", frame.lineno
    return "other", None


def _error_text(error, tb, limit=6):
    lines = traceback.format_exception(type(error), error, tb)
    noise = ("harness.py", "_pyodide", '"<exec>"', "<frozen ")
    keep = [line for line in lines if not any(mark in line for mark in noise)]
    text = "".join(keep[-limit:]).strip()
    return text[-1500:]


def rc_load(code, tests, files):
    for path in (WORK, PROJECT):
        os.makedirs(path, exist_ok=True)
    _write_files(json.loads(files) if isinstance(files, str) else files)
    os.chdir(PROJECT)
    for path in (WORK, PROJECT):
        if path not in sys.path:
            sys.path.insert(0, path)
    os.environ.setdefault("MPLBACKEND", "Agg")
    with open(os.path.join(WORK, SOLUTION + ".py"), "w", encoding="utf-8") as handle:
        handle.write(code)
    for name in list(sys.modules):
        module = sys.modules.get(name)
        origin = getattr(module, "__file__", "") or ""
        if name == SOLUTION or origin.startswith(PROJECT):
            del sys.modules[name]
    importlib.invalidate_caches()
    _state.update(tests={}, order=[], load_error=None, test_source=tests)
    # Test syntax first: a broken test file must be reported as the tests' problem, not hidden
    # behind (or blamed on) the code.
    try:
        compiled = _compile_tests(tests)
    except SyntaxError as error:
        text = "".join(traceback.format_exception_only(type(error), error)).strip()
        return json.dumps({"ok": False, "stage": "tests", "error": "The test file has a syntax error:\n" + text})
    out = io.StringIO()
    try:
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(out):
            module = importlib.import_module(SOLUTION)
    except BaseException as error:  # SyntaxError, ImportError, or a crash at import time
        _state["load_error"] = _error_text(error, error.__traceback__)
        return json.dumps({"ok": False, "stage": "code", "error": _state["load_error"], "stdout": out.getvalue()[-1000:]})
    namespace = dict(HELPERS)
    namespace.update({k: _watch(v) if isinstance(v, types.FunctionType) and v.__module__ == SOLUTION else v
                      for k, v in vars(module).items() if not k.startswith("__")})
    namespace["__name__"] = "tests"
    sys.modules.setdefault("pytest", PYTEST)  # "import pytest" in a test gets the same small shim
    namespace["_rc_assert_eq"] = _assert_eq
    try:
        exec(compiled, namespace)
    except BaseException as error:
        return json.dumps({"ok": False, "stage": "tests", "error": _error_text(error, error.__traceback__)})
    order = [k for k, v in namespace.items() if k.startswith("test_") and callable(v)]
    _state.update(tests={k: namespace[k] for k in order}, order=order)
    return json.dumps({"ok": True, "tests": [{"name": n, "kind": _kind(n)} for n in order],
                       "stdout": out.getvalue()[-1000:]})


_OPS = {ast.Eq: "==", ast.NotEq: "!=", ast.Lt: "<", ast.LtE: "<=", ast.Gt: ">", ast.GtE: ">="}


def _explain_assert(tb):
    """A bare `assert a == b` fails with no message. Re-evaluate both sides in the test's frame so the
    report shows the values, the way pytest does: "got X, expected Y"."""
    try:
        frame, lineno = None, None
        while tb is not None:
            if tb.tb_frame.f_code.co_filename == "tests.py":
                frame, lineno = tb.tb_frame, tb.tb_lineno
            tb = tb.tb_next
        if frame is None:
            return None
        node = next((n for n in ast.walk(ast.parse(_state.get("test_source", "")))
                     if isinstance(n, ast.Assert) and n.lineno <= lineno <= (n.end_lineno or n.lineno)), None)
        if node is None or not isinstance(node.test, ast.Compare) or len(node.test.ops) != 1:
            return None
        env = dict(frame.f_globals)
        env.update(frame.f_locals)
        value = lambda expr: eval(compile(ast.Expression(expr), "tests.py", "eval"), env)
        left, right, op = node.test.left, node.test.comparators[0], type(node.test.ops[0])
        # assert abs(result - expected) < tol
        if (isinstance(left, ast.Call) and getattr(left.func, "id", "") == "abs" and len(left.args) == 1
                and isinstance(left.args[0], ast.BinOp) and isinstance(left.args[0].op, ast.Sub) and op in (ast.Lt, ast.LtE)):
            got, want, tol = value(left.args[0].left), value(left.args[0].right), value(right)
            return f"got {_short(_plain(got))}, expected {_short(_plain(want))} (absolute tolerance {tol:g})"
        got, want = value(left), value(right)
        if op is ast.Eq:
            if isinstance(want, _Approx):
                return f"got {_short(_plain(got))}, expected {_short(_plain(want.expected))} (relative tolerance {want.rel:g}, absolute {want.abs:g})"
            if isinstance(got, _Approx):
                got, want = want, got.expected
            return f"got {_short(_plain(got))}, expected {_short(_plain(want))}"
        return f"{ast.unparse(node.test)} was false: left side {_short(_plain(got))}, right side {_short(_plain(want))}"
    except Exception:
        return None


def rc_run_one(name):
    test = _state["tests"].get(name)
    if test is None:
        return json.dumps({"name": name, "status": "missing", "message": "test not found"})
    out = io.StringIO()
    start = time.perf_counter()
    status, message, where, line = "pass", "", None, None
    _state.update(notes=[], returned={}, relation=False, near_zero=False)
    try:
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(out):
            test()
    except AssertionError as error:
        status = "fail"
        where, line = _where(error.__traceback__)
        message = str(error) or _explain_assert(error.__traceback__) or _error_text(error, error.__traceback__, 3)
        if where == "code":  # an assert inside the code itself fired
            status, message = "error", _error_text(error, error.__traceback__)
    except BaseException as error:
        where, line = _where(error.__traceback__)
        status = "error" if where == "code" else "broken"
        message = _error_text(error, error.__traceback__)
        if isinstance(error, TypeError) and where == "test" and "argument" in str(error):
            status = "error"  # the call did not match the function's signature
    failed = status == "fail"
    relation, near_zero = failed and _state["relation"], failed and _state["near_zero"]
    _state["returned"] = {}
    return json.dumps({"name": name, "kind": _kind(name), "status": status, "message": message[:1500],
                       "note": "; ".join(dict.fromkeys(_state["notes"]))[:400],
                       "relation": relation, "near_zero": near_zero,
                       "where": where, "line": line, "stdout": out.getvalue()[-800:],
                       "ms": round((time.perf_counter() - start) * 1000, 1)})


def rc_run_script(code):
    out = io.StringIO()
    namespace = {"__name__": "__main__"}
    os.makedirs(PROJECT, exist_ok=True)
    os.chdir(PROJECT)
    try:
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(out):
            exec(compile(code, SOLUTION + ".py", "exec"), namespace)
    except BaseException as error:
        return json.dumps({"ok": False, "error": _error_text(error, error.__traceback__), "stdout": out.getvalue()[-3000:]})
    return json.dumps({"ok": True, "stdout": out.getvalue()[-3000:]})


# ---------- deadlines (so a planted mistake that loops forever does not need a worker restart) ----------

class _Deadline(Exception):
    pass


@contextlib.contextmanager
def _deadline(seconds):
    if not seconds:
        yield
        return
    end = time.perf_counter() + seconds
    counter = [0]

    def tracer(frame, event, arg):
        counter[0] += 1
        if counter[0] % 2000 == 0 and time.perf_counter() > end:
            raise _Deadline(f"stopped after {seconds:g} s")
        return tracer

    previous = sys.gettrace()
    sys.settrace(tracer)
    try:
        yield
    finally:
        sys.settrace(previous)


# ---------- planted mistakes (mutation testing) ----------

_ARITH = {ast.Add: ast.Sub, ast.Sub: ast.Add, ast.Mult: ast.Div, ast.Div: ast.Mult,
          ast.FloorDiv: ast.Div, ast.Pow: ast.Mult, ast.Mod: ast.FloorDiv}
_CMP = {ast.Lt: ast.LtE, ast.LtE: ast.Lt, ast.Gt: ast.GtE, ast.GtE: ast.Gt, ast.Eq: ast.NotEq,
        ast.NotEq: ast.Eq, ast.Is: ast.IsNot, ast.IsNot: ast.Is, ast.In: ast.NotIn, ast.NotIn: ast.In}
_BOOL = {ast.And: ast.Or, ast.Or: ast.And}


def _is_site(node):
    if isinstance(node, (ast.BinOp, ast.AugAssign)):
        return type(node.op) in _ARITH
    if isinstance(node, ast.Compare):
        return len(node.ops) == 1 and type(node.ops[0]) in _CMP
    if isinstance(node, ast.BoolOp):
        return type(node.op) in _BOOL
    if isinstance(node, ast.Constant):
        return type(node.value) in (int, float)
    if isinstance(node, ast.UnaryOp):
        return isinstance(node.op, ast.USub)
    return isinstance(node, ast.Raise)


class _Mutator(ast.NodeTransformer):
    """Visits function bodies in a fixed order; counts mutation sites, or changes site number k."""

    def __init__(self, k=-1):
        self.k, self.i, self.depth, self.change = k, -1, 0, None

    def visit(self, node):
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            self.depth += 1
            node = self.generic_visit(node)
            self.depth -= 1
            return node
        if self.depth and _is_site(node):
            self.i += 1
            if self.i == self.k:
                return self._mutate(node)
        return self.generic_visit(node)

    def _mutate(self, node):
        before = ast.unparse(node)
        line = getattr(node, "lineno", None)
        if isinstance(node, ast.Raise):
            self.change = (line, f"removed `{before[:60]}`")
            return ast.copy_location(ast.Pass(), node)
        if isinstance(node, ast.UnaryOp):
            self.change = (line, f"`{before[:50]}` → `{ast.unparse(node.operand)[:50]}`")
            return node.operand
        if isinstance(node, (ast.BinOp, ast.AugAssign)):
            node.op = _ARITH[type(node.op)]()
        elif isinstance(node, ast.Compare):
            node.ops = [_CMP[type(node.ops[0])]()]
        elif isinstance(node, ast.BoolOp):
            node.op = _BOOL[type(node.op)]()
        elif isinstance(node, ast.Constant):
            v = node.value
            node.value = v + 1 if isinstance(v, int) else (v * 2 if v else 1.0)
        after = ast.unparse(node)
        self.change = (line, f"`{before[:50]}` → `{after[:50]}`")
        return node


def rc_mutants(code, max_n=10):
    """Up to max_n copies of the code, each with one small planted mistake inside a function."""
    try:
        tree = ast.parse(code)
    except SyntaxError:
        return []
    counter = _Mutator()
    counter.visit(copy.deepcopy(tree))
    total = counter.i + 1
    if total <= 0:
        return []
    picks = list(range(total)) if total <= max_n else sorted({round(j * (total - 1) / (max_n - 1)) for j in range(max_n)})
    original = ast.unparse(tree)
    out = []
    for k in picks:
        mutator = _Mutator(k)
        changed = ast.fix_missing_locations(mutator.visit(copy.deepcopy(tree)))
        text = ast.unparse(changed)
        if text == original or mutator.change is None:
            continue
        try:
            compile(text, "mutant.py", "exec")
        except SyntaxError:
            continue
        out.append({"index": k, "line": mutator.change[0], "description": mutator.change[1], "code": text + "\n"})
    return out


def rc_run_all(limit=4.0):
    """Run every loaded test; stop at the first one that does not pass (used for planted mistakes)."""
    if _state["load_error"]:
        return {"status": "caught", "by": None, "reason": "the changed code did not load"}
    for name in _state["order"]:
        _state["returned"] = {}
        out = io.StringIO()
        try:
            with _deadline(limit), contextlib.redirect_stdout(out), contextlib.redirect_stderr(out):
                _state["tests"][name]()
        except _Deadline:
            return {"status": "caught", "by": name, "reason": "the changed code ran too long"}
        except BaseException as error:
            kind = "a wrong value" if isinstance(error, AssertionError) else type(error).__name__
            return {"status": "caught", "by": name, "reason": kind}
    return {"status": "survived", "by": None, "reason": ""}


# ---------- comparing a rewrite with the original ----------

_cmp = {"cases": [], "orig": None, "new": None}


def _normalize_case(item, i):
    if isinstance(item, dict) and ("args" in item or "kwargs" in item):
        args, kwargs, label = item.get("args", ()), item.get("kwargs", {}) or {}, item.get("label")
    else:
        args, kwargs, label = item, {}, None
    if not isinstance(args, (tuple, list)):
        args = (args,)
    return {"args": tuple(args), "kwargs": dict(kwargs), "label": str(label) if label else f"input {i + 1}"}


def _import_fresh(name, path, text):
    with open(path, "w", encoding="utf-8") as handle:
        handle.write(text)
    sys.modules.pop(name, None)
    importlib.invalidate_caches()
    return importlib.import_module(name)


def rc_compare_load(original, code, cases, func, files):
    for path in (WORK, PROJECT):
        os.makedirs(path, exist_ok=True)
        if path not in sys.path:
            sys.path.insert(0, path)
    _write_files(files)
    os.chdir(PROJECT)
    os.environ.setdefault("MPLBACKEND", "Agg")
    for stage, name, text in (("original", "original_impl", original), ("code", SOLUTION, code)):
        try:
            with contextlib.redirect_stdout(io.StringIO()):
                module = _import_fresh(name, os.path.join(WORK, name + ".py"), text)
            fn = getattr(module, func)
        except BaseException as error:
            return {"ok": False, "stage": stage, "error": _error_text(error, error.__traceback__)}
        _cmp["orig" if stage == "original" else "new"] = fn
    try:
        namespace = {"__name__": "cases"}
        exec(compile(cases, "cases.py", "exec"), namespace)
        raw = list(namespace["cases"]())
        items = [_normalize_case(item, i) for i, item in enumerate(raw)]
        if "big_case" in namespace:
            big = _normalize_case(namespace["big_case"](), len(items))
            big["label"] = "large input (also used for timing)"
            big["timing"] = True
            items.append(big)
    except BaseException as error:
        return {"ok": False, "stage": "cases", "error": _error_text(error, error.__traceback__)}
    _cmp["cases"] = items
    return {"ok": True, "count": len(items), "labels": [c["label"] for c in items],
            "timing": next((i for i, c in enumerate(items) if c.get("timing")), len(items) - 1)}


def _call(fn, case):
    args, kwargs = copy.deepcopy(case["args"]), copy.deepcopy(case["kwargs"])
    try:
        with contextlib.redirect_stdout(io.StringIO()):
            return fn(*args, **kwargs), None, args, kwargs
    except _Deadline:
        raise
    except BaseException as error:
        return None, error, args, kwargs


def _call_error(error):
    """A TypeError raised while binding the arguments, before any line of the function ran (for
    example normalize(1, 2, 3) for def normalize(values)). The input, not the code, is wrong."""
    if not isinstance(error, TypeError):
        return False
    tb = error.__traceback__
    while tb is not None and tb.tb_frame.f_code is not _call.__code__:
        tb = tb.tb_next
    return tb is not None and tb.tb_next is None


def _max_rel(a, b):
    worst = 0.0
    if isinstance(a, dict) and isinstance(b, dict):
        for key in set(a) & set(b):
            worst = max(worst, _max_rel(a[key], b[key]))
        return worst
    if isinstance(a, list) and isinstance(b, list):
        for x, y in zip(a, b):
            worst = max(worst, _max_rel(x, y))
        return worst
    try:
        x, y = float(a), float(b)
    except (TypeError, ValueError):
        return worst
    if math.isnan(x) or math.isnan(y) or math.isinf(x) or math.isinf(y) or x == y:
        return worst
    return abs(x - y) / max(abs(x), abs(y), 1e-300)


def _compare_case(i, rel, abs_tol):
    case = _cmp["cases"][i]
    want, err_a, args_a, kw_a = _call(_cmp["orig"], case)
    got, err_b, args_b, kw_b = _call(_cmp["new"], case)
    out = {"i": i, "label": case["label"], "args": _short(case["args"] if not case["kwargs"] else (case["args"], case["kwargs"]), 300),
           "status": "match", "detail": "", "note": "", "max_rel": 0.0, "timing": bool(case.get("timing"))}
    if err_a and err_b and _call_error(err_a) and _call_error(err_b):
        # Neither version ran: comparing their errors says nothing (real run: 15 of 17 inputs were
        # written as normalize(1, 2, 3) and counted as "same").
        shown = ", ".join([_short(a, 60) for a in case["args"]] + [f"{k}={_short(v, 60)}" for k, v in case["kwargs"].items()])
        out.update(status="uncallable", detail=f"neither version could be called as {getattr(_cmp['orig'], '__name__', 'f')}({shown}): {err_a}")
        return out
    if err_a and err_b:
        if type(err_a) is type(err_b):
            out["detail"] = f"both raised {type(err_a).__name__}"
        else:
            out.update(status="mismatch", detail=f"the original raised {type(err_a).__name__}, the new version raised {type(err_b).__name__}: {err_b}")
        return out
    if err_a:
        out.update(status="mismatch", detail=f"the original raised {type(err_a).__name__}: {err_a}; the new version returned {_short(got, 120)}")
        return out
    if err_b:
        out.update(status="mismatch", detail=f"the new version raised {type(err_b).__name__}: {err_b}")
        return out
    a, b = _plain(want), _plain(got)
    problem = _close(b, a, rel, abs_tol, "")
    if problem:
        out.update(status="mismatch", detail=problem.replace("got", "new version gave", 1).replace("expected", "original gave", 1))
    out["max_rel"] = _max_rel(a, b)
    if _plain(args_a) != _plain(args_b) or _plain(kw_a) != _plain(kw_b):
        out.update(status="mismatch", detail=(out["detail"] + "; " if out["detail"] else "") + "the new version changes its inputs differently from the original (for example modifying a list or array in place)")
    if type(want) is not type(got):
        out["note"] = f"returns {type(got).__name__} instead of {type(want).__name__}"
    return out


def rc_compare_one(i, rel=1e-9, abs_tol=0.0):
    return _compare_case(i, rel, abs_tol)


def rc_compare_all(rel=1e-9, abs_tol=0.0, limit=4.0):
    """Used for planted mistakes in a rewrite: stop at the first input whose result differs."""
    try:
        with _deadline(limit):
            for i in range(len(_cmp["cases"])):
                r = _compare_case(i, rel, abs_tol)
                if r["status"] not in ("match", "uncallable"):
                    return {"status": "caught", "by": r["label"], "reason": "a different result"}
    except _Deadline:
        return {"status": "caught", "by": None, "reason": "the changed code ran too long"}
    return {"status": "survived", "by": None, "reason": ""}


def rc_time(which, i, budget=2.0):
    """Seconds per call for one input: repeat until each measurement takes about 0.2 s, keep the median
    of 5. Also the peak memory of one call (tracemalloc, which numpy reports to), measured separately
    so it does not slow the timing: a vectorized rewrite can trade time for a lot of memory."""
    import tracemalloc
    fn = _cmp["orig" if which == "original" else "new"]
    case = _cmp["cases"][i]
    args, kwargs = copy.deepcopy(case["args"]), copy.deepcopy(case["kwargs"])
    with contextlib.redirect_stdout(io.StringIO()):
        tracemalloc.start()
        try:
            fn(*copy.deepcopy(args), **copy.deepcopy(kwargs))
            peak = tracemalloc.get_traced_memory()[1]
        finally:
            tracemalloc.stop()
        start = time.perf_counter()
        fn(*copy.deepcopy(args), **copy.deepcopy(kwargs))
        single = time.perf_counter() - start
        n = 1 if single > 0.2 else max(1, min(100000, int(0.2 / max(single, 1e-7))))
        repeats = 3 if single * n * 5 > budget else 5
        samples = []
        for _ in range(repeats):
            start = time.perf_counter()
            for _ in range(n):
                fn(*args, **kwargs)
            samples.append((time.perf_counter() - start) / n)
    samples.sort()
    return {"per_call": samples[len(samples) // 2], "calls": n * repeats, "peak_bytes": peak}


# ---------- single entry point ----------

def rc_dispatch(op, payload):
    p = json.loads(payload) if isinstance(payload, str) else payload
    if op == "inspect":
        return rc_inspect(p["code"])
    if op == "load":
        return rc_load(p["code"], p["tests"], p.get("files") or {})
    if op == "run":
        return rc_run_one(p["name"])
    if op == "script":
        return rc_run_script(p["code"])
    if op == "mutants":
        result = rc_mutants(p["code"], p.get("max", 10))
    elif op == "runall":
        result = rc_run_all(p.get("limit", 4.0))
    elif op == "compare_load":
        result = rc_compare_load(p["original"], p["code"], p["cases"], p["func"], p.get("files") or {})
    elif op == "compare_one":
        result = rc_compare_one(p["i"], p.get("rel", 1e-9), p.get("abs", 0.0))
    elif op == "compare_all":
        result = rc_compare_all(p.get("rel", 1e-9), p.get("abs", 0.0), p.get("limit", 4.0))
    elif op == "time":
        result = rc_time(p["which"], p["i"])
    elif op == "project_graph":
        result = rc_project_graph(p.get("files") or {}, p.get("data") or [])
    else:
        raise ValueError("unknown operation " + op)
    return json.dumps(result)


# ---------- project map (deterministic: Python's own parser, no model) ----------

def _notebook_source(text):
    try:
        nb = json.loads(text)
    except ValueError:
        return ""
    cells = []
    for cell in nb.get("cells", []):
        if cell.get("cell_type") != "code":
            continue
        src = cell.get("source", "")
        src = "".join(src) if isinstance(src, list) else str(src)
        cells.append("\n".join(line for line in src.split("\n") if not line.lstrip().startswith(("%", "!"))))
    return "\n".join(cells)


def _module_names(path):
    stem = path[:-3] if path.endswith(".py") else path.rsplit(".", 1)[0]
    parts = [p for p in stem.split("/") if p]
    if parts and parts[-1] == "__init__":
        parts = parts[:-1]
    return [".".join(parts[k:]) for k in range(len(parts))] if parts else []


def rc_project_graph(files, data_paths):
    """files: {path: text} for .py/.ipynb; data_paths: list of data file paths.
    Returns file-level edges tagged 'seen' (an import or a resolved call in the code) or
    'guessed' (a call matched only by name, or a string that mentions a data file's name)."""
    modules = {}
    parsed = {}
    for path, text in files.items():
        source = _notebook_source(text) if path.endswith(".ipynb") else text
        try:
            tree = ast.parse(source)
        except SyntaxError as error:
            parsed[path] = {"error": f"line {error.lineno}: {error.msg}"}
            continue
        parsed[path] = {"tree": tree}
        if path.endswith(".py"):
            for name in _module_names(path):
                modules.setdefault(name, []).append(path)

    def resolve(module, importer, level=0):
        if level:
            base = importer.split("/")[:-1]
            base = base[: len(base) - (level - 1)] if level > 1 else base
            module = ".".join(base + ([module] if module else []))
        candidates = modules.get(module, [])
        if not candidates:
            return None, None
        if len(candidates) == 1:
            return candidates[0], "seen"
        folder = importer.rsplit("/", 1)[0] if "/" in importer else ""
        near = [c for c in candidates if (c.rsplit("/", 1)[0] if "/" in c else "") == folder]
        return (near[0], "seen") if near else (candidates[0], "guessed")

    defs = {}
    for path, item in parsed.items():
        if "tree" not in item:
            continue
        names = []
        for node in item["tree"].body:
            if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
                names.append(node.name)
                if isinstance(node, ast.ClassDef):
                    names += [f"{node.name}.{b.name}" for b in node.body if isinstance(b, (ast.FunctionDef, ast.AsyncFunctionDef))]
        defs[path] = names
    by_name = {}
    for path, names in defs.items():
        for name in names:
            if "." not in name:
                by_name.setdefault(name, []).append(path)

    edges = {}

    def add(src, dst, kind, provenance, detail):
        if not dst or dst == src:
            return
        key = (src, dst, kind, provenance)
        entry = edges.setdefault(key, {"from": src, "to": dst, "kind": kind, "provenance": provenance, "details": []})
        if detail and detail not in entry["details"] and len(entry["details"]) < 6:
            entry["details"].append(detail)

    data_by_base = {}
    for d in data_paths:
        data_by_base.setdefault(d.rsplit("/", 1)[-1].lower(), []).append(d)

    for path, item in parsed.items():
        tree = item.get("tree")
        if tree is None:
            continue
        bound, aliases = {}, {}
        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                for a in node.names:
                    target, how = resolve(a.name, path)
                    if target:
                        add(path, target, "imports", how, f"import {a.name}")
                        aliases[a.asname or a.name.split(".")[0]] = target if a.asname or "." not in a.name else None
            elif isinstance(node, ast.ImportFrom):
                target, how = resolve(node.module or "", path, node.level)
                for a in node.names:
                    sub, sub_how = resolve(((node.module + ".") if node.module else "") + a.name, path, node.level)
                    if sub:  # "from pkg import module"
                        add(path, sub, "imports", sub_how, f"from {node.module or '.'} import {a.name}")
                        aliases[a.asname or a.name] = sub
                    elif target:
                        add(path, target, "imports", how, f"from {node.module or '.'} import {a.name}")
                        bound[a.asname or a.name] = (target, a.name)
        local = set(defs.get(path, []))
        for node in ast.walk(tree):
            if isinstance(node, ast.Call):
                fn = node.func
                if isinstance(fn, ast.Name):
                    name = fn.id
                    if name in bound:
                        add(path, bound[name][0], "calls", "seen", f"{bound[name][1]}()")
                    elif name not in local and name in by_name:
                        others = [p for p in by_name[name] if p != path]
                        if len(others) == 1:
                            add(path, others[0], "calls", "guessed", f"{name}() (same name)")
                elif isinstance(fn, ast.Attribute) and isinstance(fn.value, ast.Name) and aliases.get(fn.value.id):
                    target = aliases[fn.value.id]
                    if fn.attr in defs.get(target, []):
                        add(path, target, "calls", "seen", f"{fn.value.id}.{fn.attr}()")
            elif isinstance(node, ast.Constant) and isinstance(node.value, str) and 2 < len(node.value) < 300:
                text = node.value.replace("\\", "/").lower()
                base = text.rsplit("/", 1)[-1]
                same_name = data_by_base.get(base, [])
                exact = [d for d in same_name if text.endswith(d.lower())]
                for d in (exact or same_name):
                    add(path, d, "reads", "guessed", f'mentions "{node.value[:60]}"')
    return {
        "files": {p: {"defs": defs.get(p, []), "error": item.get("error")} for p, item in parsed.items()},
        "edges": list(edges.values()),
    }
