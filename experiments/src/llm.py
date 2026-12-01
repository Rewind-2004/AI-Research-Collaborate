"""Minimal LLM client. Logs tokens and wall-clock time per call.

- Model names starting with "claude" go to the Anthropic API (needs ANTHROPIC_API_KEY).
  Current Claude models do not accept temperature/seed, so those are ignored there;
  run-to-run variation then comes from the model's own sampling.
- Model names starting with "muse" go to Meta's OpenAI-compatible API. Settings are read
  from the environment or from ../.env (MUSE_BASE_URL, MUSE_API_KEY). These are reasoning
  models: we use reasoning_effort=low, and out_tokens include the hidden reasoning tokens
  (they are billed).
- Model names starting with "qwen2.5-coder-32b" go to our vLLM server on Modal
  (modal_llm.py; MODAL_LLM_URL and MODAL_LLM_KEY in ../.env). Modal bills GPU time, not
  tokens, so modal_spent() estimates it from call times (see _modal_cost).
- Model names starting with "compat:" go to any OpenAI-compatible chat completions endpoint
  (Gemini, a campus gateway, vLLM, ...): "compat:gemini-3-flash-preview" sends model
  "gemini-3-flash-preview" to COMPAT_BASE_URL with COMPAT_API_KEY (environment or ../.env).
  Optional: COMPAT_REASONING_EFFORT (default "low"; "" to omit).
- Everything else goes to a local Ollama server (e.g. "qwen2.5-coder:7b"). OLLAMA_THINK=false
  turns off reasoning on thinking models such as Gemma 4 or Qwen3.
"""
import os
import random
import re
import threading
import time
from pathlib import Path

import requests

OLLAMA = "http://localhost:11434/api/chat"
SYSTEM = "You are an expert assistant helping a scientist write correct, reproducible Python code."
CLAUDE_EFFORT = os.environ.get("CLAUDE_EFFORT", "low")   # low keeps cost/latency down
MUSE_EFFORT = os.environ.get("MUSE_EFFORT", "low")

_claude = None


def _load_env():
    env = Path(__file__).resolve().parent.parent / ".env"
    if env.exists():
        for line in env.read_text().splitlines():
            if "=" in line and not line.lstrip().startswith("#"):
                k, v = line.split("=", 1)
                os.environ.setdefault(k.strip(), v.strip())


_load_env()


def _chat_claude(model, user, max_tokens):
    global _claude
    import anthropic
    if _claude is None:
        _claude = anthropic.Anthropic(max_retries=6)
    r = _claude.messages.create(
        model=model, max_tokens=max(max_tokens, 4000) + 8000,   # room for adaptive thinking
        system=SYSTEM, messages=[{"role": "user", "content": user}],
        output_config={"effort": CLAUDE_EFFORT})
    text = "".join(b.text for b in r.content if b.type == "text")
    return text, r.usage.input_tokens, r.usage.output_tokens


_muse_lock = threading.Lock()
_muse_next = [0.0]          # earliest time the next request may start (client-side rate cap)
_muse_pause = [0.0]         # shared back-off after a 429: every thread waits until then
MUSE_MAX_RPM = float(os.environ.get("MUSE_MAX_RPM", 30))


def _muse_slot():
    while True:
        with _muse_lock:
            now = time.time()
            start = max(now, _muse_next[0], _muse_pause[0])
            if start <= now:
                _muse_next[0] = now + 60.0 / MUSE_MAX_RPM
                return
        time.sleep(min(5.0, start - now) + 0.05)


# Hard budget guard: every Muse call is appended to a ledger shared by all processes; once the
# total reaches MUSE_BUDGET_USD no new call is made.
LEDGER = Path(__file__).resolve().parent.parent / "results" / "muse_spend.csv"
MUSE_BUDGET_USD = float(os.environ.get("MUSE_BUDGET_USD", 40))


def muse_spent():
    if not LEDGER.exists():
        return 0.0
    return sum(float(l.rsplit(",", 1)[1]) for l in LEDGER.read_text().splitlines()[1:] if "," in l)


def _ledger_add(model, tin, tout):
    with _muse_lock:
        new = not LEDGER.exists()
        with LEDGER.open("a") as f:
            if new:
                f.write("time,model,in_tokens,out_tokens,usd\n")
            f.write(f"{time.strftime('%Y-%m-%d %H:%M:%S')},{model},{tin},{tout},{price(model, tin, tout):.6f}\n")


def _chat_muse(model, user, seed, temperature, max_tokens):
    spent = muse_spent()
    if spent >= MUSE_BUDGET_USD:
        raise RuntimeError(f"Muse budget reached: ${spent:.2f} >= ${MUSE_BUDGET_USD:.2f} (MUSE_BUDGET_USD)")
    url = os.environ["MUSE_BASE_URL"].rstrip("/") + "/chat/completions"
    headers = {"Authorization": f"Bearer {os.environ['MUSE_API_KEY']}"}
    body = {"model": model, "temperature": temperature, "seed": seed,
            "reasoning_effort": MUSE_EFFORT,
            "max_completion_tokens": max(max_tokens, 4000) + 8000,   # room for reasoning
            "messages": [{"role": "system", "content": SYSTEM}, {"role": "user", "content": user}]}
    for attempt in range(40):
        _muse_slot()
        try:
            r = requests.post(url, json=body, headers=headers, timeout=600)
        except (requests.ConnectionError, requests.Timeout):
            time.sleep(min(60, 2 ** min(attempt, 6)) + random.random())
            continue
        if r.status_code == 429:   # rate limited: everyone waits for retry-after (429s count as requests)
            wait = float(r.headers.get("retry-after", 60)) + random.random() * 5
            with _muse_lock:
                _muse_pause[0] = max(_muse_pause[0], time.time() + wait)
            continue
        if r.status_code >= 500:
            time.sleep(min(60, 2 ** min(attempt, 6)) + random.random())
            continue
        r.raise_for_status()
        j = r.json()
        text = j["choices"][0]["message"].get("content") or ""
        u = j.get("usage", {})
        tin, tout = u.get("prompt_tokens", 0), u.get("completion_tokens", 0)
        _ledger_add(model, tin, tout)
        return text, tin, tout
    raise RuntimeError("Muse API: too many retries")


MODAL_LEDGER = LEDGER.parent / "modal_calls.csv"
MODAL_BUDGET_USD = float(os.environ.get("MODAL_BUDGET_USD", 35))
MODAL_SCALEDOWN_S = 300      # container stays up 5 min after the last request
MODAL_COLDSTART_S = 600      # assumed billed start-up time when the container was down
_modal_lock = threading.Lock()


def modal_spent():
    """Estimated US$ of GPU time: union of [call start, call end + scaledown], plus a
    cold start whenever the container had shut down. An over-estimate by design."""
    if not MODAL_LEDGER.exists():
        return 0.0
    iv = sorted(tuple(map(float, l.split(",")[:2])) for l in MODAL_LEDGER.read_text().splitlines()[1:] if l)
    total, cur_s, cur_e = 0.0, None, None
    for s0, e0 in iv:
        if cur_e is None or s0 > cur_e:
            if cur_e is not None:
                total += cur_e - cur_s
            total += MODAL_COLDSTART_S
            cur_s, cur_e = s0, e0 + MODAL_SCALEDOWN_S
        else:
            cur_e = max(cur_e, e0 + MODAL_SCALEDOWN_S)
    if cur_e is not None:
        total += cur_e - cur_s
    return total / 3600 * float(os.environ.get("MODAL_GPU_PRICE_PER_H", 2.5))


def _chat_modal(model, user, seed, temperature, max_tokens):
    spent = modal_spent()
    if spent >= MODAL_BUDGET_USD:
        raise RuntimeError(f"Modal budget reached: ~${spent:.2f} >= ${MODAL_BUDGET_USD:.2f} (MODAL_BUDGET_USD)")
    url = os.environ["MODAL_LLM_URL"].rstrip("/") + "/v1/chat/completions"
    headers = {"Authorization": f"Bearer {os.environ['MODAL_LLM_KEY']}"}
    body = {"model": model, "temperature": temperature, "seed": seed, "max_tokens": max_tokens,
            "messages": [{"role": "system", "content": SYSTEM}, {"role": "user", "content": user}]}
    t0 = time.time()
    for attempt in range(30):
        try:
            r = requests.post(url, json=body, headers=headers, timeout=1800)  # first call waits for boot
        except (requests.ConnectionError, requests.Timeout):
            time.sleep(min(60, 2 ** min(attempt, 6)) + random.random())
            continue
        if r.status_code in (429, 502, 503, 504) or r.status_code >= 500:
            time.sleep(min(60, 2 ** min(attempt, 6)) + random.random())
            continue
        r.raise_for_status()
        j = r.json()
        u = j.get("usage", {})
        with _modal_lock:
            new = not MODAL_LEDGER.exists()
            with MODAL_LEDGER.open("a") as f:
                if new:
                    f.write("start,end,model,in_tokens,out_tokens\n")
                f.write(f"{t0:.1f},{time.time():.1f},{model},{u.get('prompt_tokens', 0)},{u.get('completion_tokens', 0)}\n")
        return (j["choices"][0]["message"].get("content") or "",
                u.get("prompt_tokens", 0), u.get("completion_tokens", 0))
    raise RuntimeError("Modal server: too many retries")


_compat_plain = [False]      # set once the server has rejected the optional fields


def _chat_compat(model, user, seed, temperature, max_tokens):
    base = os.environ.get("COMPAT_BASE_URL", "").rstrip("/")
    key = os.environ.get("COMPAT_API_KEY", "")
    if not base or not key:
        raise RuntimeError("Set COMPAT_BASE_URL and COMPAT_API_KEY (environment or experiments/.env)")
    url = base if base.endswith("/chat/completions") else base + "/chat/completions"
    headers = {"Authorization": f"Bearer {key}"}
    body = {"model": model, "temperature": temperature, "seed": seed,
            "max_tokens": max(max_tokens, 4000) + 8000,          # room for hidden reasoning
            "messages": [{"role": "system", "content": SYSTEM}, {"role": "user", "content": user}]}
    effort = os.environ.get("COMPAT_REASONING_EFFORT", "low")
    if effort:
        body["reasoning_effort"] = effort
    if _compat_plain[0]:
        body.pop("seed"); body.pop("reasoning_effort", None)
    dropped = _compat_plain[0]
    for attempt in range(30):
        try:
            r = requests.post(url, json=body, headers=headers, timeout=600)
        except (requests.ConnectionError, requests.Timeout):
            time.sleep(min(60, 2 ** min(attempt, 6)) + random.random())
            continue
        if r.status_code == 400 and not dropped:
            # Some compatible servers reject optional fields; retry once without them.
            for field in ("seed", "reasoning_effort"):
                body.pop(field, None)
            dropped = _compat_plain[0] = True
            continue
        if r.status_code == 429 or r.status_code >= 500:
            time.sleep(float(r.headers.get("retry-after", 0)) or min(60, 2 ** min(attempt, 6)) + random.random())
            continue
        if r.status_code >= 400:
            raise RuntimeError(f"Compatible API returned HTTP {r.status_code}: {r.text[:300]}")
        j = r.json()
        u = j.get("usage") or {}
        return (j["choices"][0]["message"].get("content") or "",
                u.get("prompt_tokens", 0), u.get("completion_tokens", 0))
    raise RuntimeError("Compatible API: too many retries")


def price(model, in_tokens, out_tokens):
    """US$ for a call (Muse prices from .env; 0 for local models)."""
    if model.startswith("muse"):
        return (in_tokens * float(os.environ.get("MUSE_INPUT_PRICE_PER_M", 0))
                + out_tokens * float(os.environ.get("MUSE_OUTPUT_PRICE_PER_M", 0))) / 1e6
    return 0.0


def chat(model: str, user: str, seed: int = 0, temperature: float = 0.2,
         max_tokens: int = 1024, num_ctx: int = 12288) -> dict:
    t0 = time.time()
    if model.startswith("claude"):
        text, tin, tout = _chat_claude(model, user, max_tokens)
    elif model.startswith("muse"):
        text, tin, tout = _chat_muse(model, user, seed, temperature, max_tokens)
    elif model.startswith("compat:"):
        text, tin, tout = _chat_compat(model[len("compat:"):], user, seed, temperature, max_tokens)
    elif model.startswith("qwen2.5-coder-32b"):
        text, tin, tout = _chat_modal(model, user, seed, temperature, max_tokens)
    else:
        body = {
            "model": model,
            "messages": [{"role": "system", "content": SYSTEM},
                         {"role": "user", "content": user}],
            "stream": False,
            "options": {"temperature": temperature, "seed": seed,
                        "num_predict": max_tokens, "num_ctx": num_ctx},
        }
        # OLLAMA_THINK=false turns off reasoning on thinking models (much faster); unset keeps the default.
        think = os.environ.get("OLLAMA_THINK", "").strip().lower()
        if think:
            body["think"] = think not in ("0", "false", "no", "off")
        r = requests.post(OLLAMA, json=body, timeout=1800)
        r.raise_for_status()
        j = r.json()
        text, tin, tout = j["message"]["content"], j.get("prompt_eval_count", 0), j.get("eval_count", 0)
    # Thinking models (Qwen3, DeepSeek-R1, ...) may put their reasoning inline; keep only the answer.
    text = re.sub(r"<think>.*?(</think>|$)", "", text, flags=re.S).strip()
    return {"text": text, "in_tokens": tin, "out_tokens": tout, "seconds": time.time() - t0}
