"""Test harness that runs inside Pyodide (Python compiled to WebAssembly, in a Web Worker).

The page calls these functions through the worker:
  rc_inspect(code)                  -> JSON: syntax errors and top-level function signatures
  rc_load(code, tests, files)       -> JSON: writes the files, imports the code, collects test_* functions
  rc_run_one(name)                  -> JSON: runs one collected test and classifies the outcome
  rc_run_script(code)               -> JSON: runs a whole script and captures output

One test runs per call so the page can stop a test that hangs (by ending the worker)
and still report the others.
"""
import ast
import contextlib
import importlib
import io
import json
import math
import os
import sys
import time
import traceback

WORK = "/work"
PROJECT = "/project"
SOLUTION = "solution"
_state = {"tests": {}, "order": [], "load_error": None}


# ---------- helpers available to every test ----------

def _plain(value):
    """Turn numpy arrays, pandas objects and tuples into plain Python for comparison."""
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
    return f"{path}got {x!r}, expected {y!r} (relative tolerance {rel:g}, absolute {abs_tol:g})"


def check_close(actual, expected, rel=1e-6, abs=0.0, label=""):
    """Assert two numbers, sequences or dicts match within a tolerance; the message shows both values."""
    problem = _close(_plain(actual), _plain(expected), rel, abs, "")
    if problem:
        raise AssertionError((label + ": " if label else "") + problem)


def check_equal(actual, expected, label=""):
    a, b = _plain(actual), _plain(expected)
    if a != b:
        raise AssertionError((label + ": " if label else "") + f"got {_short(a)}, expected {_short(b)}")


def check_true(condition, label=""):
    if not condition:
        raise AssertionError(label or "condition was false")


def check_raises(exception_types, function, *args, **kwargs):
    try:
        function(*args, **kwargs)
    except exception_types:
        return
    except Exception as error:  # a different error is a failure, not a pass
        raise AssertionError(f"raised {type(error).__name__}: {error}, expected {exception_types}") from None
    raise AssertionError(f"did not raise; expected {exception_types}")


HELPERS = {"check_close": check_close, "check_equal": check_equal,
           "check_true": check_true, "check_raises": check_raises}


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
    _state.update(tests={}, order=[], load_error=None)
    out = io.StringIO()
    try:
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(out):
            module = importlib.import_module(SOLUTION)
    except BaseException as error:  # SyntaxError, ImportError, or a crash at import time
        _state["load_error"] = _error_text(error, error.__traceback__)
        return json.dumps({"ok": False, "stage": "code", "error": _state["load_error"], "stdout": out.getvalue()[-1000:]})
    namespace = dict(HELPERS)
    namespace.update({k: v for k, v in vars(module).items() if not k.startswith("__")})
    namespace["__name__"] = "tests"
    try:
        compiled = compile(tests, "tests.py", "exec")
        exec(compiled, namespace)
    except BaseException as error:
        return json.dumps({"ok": False, "stage": "tests", "error": _error_text(error, error.__traceback__)})
    order = [k for k, v in namespace.items() if k.startswith("test_") and callable(v)]
    _state.update(tests={k: namespace[k] for k in order}, order=order)
    return json.dumps({"ok": True, "tests": [{"name": n, "kind": _kind(n)} for n in order],
                       "stdout": out.getvalue()[-1000:]})


def rc_run_one(name):
    test = _state["tests"].get(name)
    if test is None:
        return json.dumps({"name": name, "status": "missing", "message": "test not found"})
    out = io.StringIO()
    start = time.perf_counter()
    status, message, where, line = "pass", "", None, None
    try:
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(out):
            test()
    except AssertionError as error:
        status = "fail"
        where, line = _where(error.__traceback__)
        message = str(error) or _error_text(error, error.__traceback__, 3)
        if where == "code":  # an assert inside the code itself fired
            status, message = "error", _error_text(error, error.__traceback__)
    except BaseException as error:
        where, line = _where(error.__traceback__)
        status = "error" if where == "code" else "broken"
        message = _error_text(error, error.__traceback__)
        if isinstance(error, TypeError) and where == "test" and "argument" in str(error):
            status = "error"  # the call did not match the function's signature
    return json.dumps({"name": name, "kind": _kind(name), "status": status, "message": message[:1500],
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
