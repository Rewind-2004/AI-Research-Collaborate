"""Run generated code against the benchmark tests in an isolated subprocess."""
import contextlib
import os
import re
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path

try:
    import fcntl
except ImportError:          # Windows: no fcntl; fall back to a per-process limit
    fcntl = None

# Machine-wide cap on concurrently running test programs, shared by ALL our scripts
# (file locks, so it holds across processes). Without it, many parallel LLM workers each
# start Python + numpy/scipy at once and can exhaust RAM/swap (this froze the laptop once).
EXEC_SLOTS = int(os.environ.get("EXEC_SLOTS", 4))
_SLOT_DIR = Path(__file__).resolve().parent.parent / "results" / ".exec_slots"


_LOCAL_SLOTS = threading.BoundedSemaphore(EXEC_SLOTS)


def child_env():
    """Minimal environment for running generated code. Windows needs a few system variables
    (SYSTEMROOT, TEMP, PATH) for Python and NumPy to start."""
    env = {"MPLBACKEND": "Agg", "PYTHONIOENCODING": "utf-8", "PATH": "/usr/bin:/bin"}
    if os.name == "nt":
        for key in ("SYSTEMROOT", "WINDIR", "TEMP", "TMP", "PATH", "PATHEXT", "USERPROFILE"):
            if key in os.environ:
                env[key] = os.environ[key]
    return env


@contextlib.contextmanager
def exec_slot():
    if fcntl is None:
        with _LOCAL_SLOTS:
            yield
        return
    _SLOT_DIR.mkdir(parents=True, exist_ok=True)
    while True:
        for i in range(EXEC_SLOTS):
            f = open(_SLOT_DIR / f"slot{i}", "w")
            try:
                fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                f.close()
                continue
            try:
                yield
            finally:
                fcntl.flock(f, fcntl.LOCK_UN)
                f.close()
            return
        time.sleep(0.2)


def run_limited(*args, **kwargs):
    """subprocess.run, but at most EXEC_SLOTS at a time across all our processes."""
    with exec_slot():
        return subprocess.run(*args, **kwargs)


def extract_code(text: str) -> str:
    """Return the last ```python block in a model response (or the raw text)."""
    blocks = re.findall(r"```(?:python|py)?\s*\n(.*?)```", text, re.S)
    return blocks[-1].strip() if blocks else text.strip()


def run_tests(program: str, timeout: float = 20.0) -> dict:
    """Execute a full test program. Pass = exit code 0 within the timeout."""
    with tempfile.TemporaryDirectory() as d:
        try:
            p = run_limited([sys.executable, "-I", "-c", program], cwd=d,
                               capture_output=True, text=True, timeout=timeout,
                               env=child_env())
            ok = p.returncode == 0
            lines = p.stderr.strip().splitlines() or ["?"]
            exc = [l for l in lines if re.match(r"^[\w.]+(Error|Exception|Exit)\b", l)]
            err = "" if ok else (exc or lines)[-1][:300]
        except subprocess.TimeoutExpired:
            ok, err = False, "Timeout"
    return {"passed": ok, "error": err}
