"""Run one Research Compass job with a real local model (Ollama) and save everything it shows.

Usage: python tools/real_model_run.py <out.json> <quick|standard|deep> <case.json>

The case file gives "mode_label" ("Write code", "Check my code", ...), "task", and optionally
"known", "code", "tol" (Improve my code: exact, 1e-12, 1e-9 or 1e-6) and "background" (Explore
an idea). The page is driven with Playwright in headless Chrome; the saved JSON holds the
verdict, the steps, the final code and every prompt and reply. Answers to ask-first questions
keep their suggested defaults.
Results of these runs: docs/real-model-runs.md.

Environment: COMPASS_SITE (default: the published site), COMPASS_CHROME (a Chrome executable;
default: Playwright's own Chromium), OLLAMA_MODEL (default gemma4:26b). Against a local copy
of the site, requests to Ollama are relayed by Playwright, because OLLAMA_ORIGINS normally
allows only the published site."""
import json, os, sys, time
from playwright.sync_api import sync_playwright

SITE = os.environ.get("COMPASS_SITE", "https://rewind-2004.github.io/AI-Research-Collaborate/")
CHROME = os.environ.get("COMPASS_CHROME") or None
MODEL = os.environ.get("OLLAMA_MODEL", "gemma4:26b")

sys.stdout.reconfigure(encoding="utf-8", errors="replace")
case = json.load(open(sys.argv[3], encoding="utf-8"))
out_path = sys.argv[1]
depth = sys.argv[2] if len(sys.argv) > 2 else "deep"

def log(*a):
    print(time.strftime("%H:%M:%S"), *a, flush=True)

with sync_playwright() as p:
    browser = p.chromium.launch(executable_path=CHROME, headless=True, args=[
        "--disable-features=LocalNetworkAccessChecks,PrivateNetworkAccessSendPreflights,PrivateNetworkAccessRespectPreflightResults",
    ])
    page = browser.new_page(viewport={"width": 1280, "height": 900})
    console = []
    page.on("console", lambda m: console.append(f"[{m.type}] {m.text}"[:500]))
    if "github.io" not in SITE:
        # Ollama allows only the published site's origin; relay its requests and add the CORS header.
        def relay(route):
            if route.request.method == "OPTIONS":
                return route.fulfill(status=204, headers={"Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*", "Access-Control-Allow-Methods": "GET, POST, OPTIONS"})
            r = route.fetch(timeout=0)
            route.fulfill(response=r, headers={**r.headers, "access-control-allow-origin": "*"})
        page.route("http://localhost:11434/**", relay)
    page.goto(SITE + "?run=" + str(int(time.time())), wait_until="networkidle")
    assets = page.evaluate("[...document.scripts].map(s=>s.src).filter(s=>/pipeline/.test(s))")
    log("pipeline asset:", assets)

    page.locator("#t-api").click()
    page.locator("#ai-provider").select_option("ollama")
    page.locator("#ai-model").fill(MODEL)
    t0 = time.time()
    page.locator("#test-connection").click()
    page.wait_for_function(
        "() => { const t = document.querySelector('#conn-status')?.innerText || ''; return /Connected|Could not|failed|error/i.test(t); }",
        timeout=300000)
    conn = page.locator("#conn-status").inner_text()
    log(f"connection ({time.time() - t0:.0f}s):", conn)
    if "Connected" not in conn:
        json.dump({"error": "connection", "conn": conn, "console": console}, open(out_path, "w", encoding="utf-8"), indent=1)
        sys.exit(1)

    page.locator("#t-assistant").click()
    page.locator(".modes label", has_text=case["mode_label"]).click()
    if case.get("code"):
        page.locator("#q-code").fill(case["code"])
    if page.locator("#q-depth").is_visible():  # Explore an idea has no depth
        page.locator("#q-depth").select_option(depth)
    page.locator("#q-task").fill(case["task"])
    if case.get("known"):
        page.locator("#q-known").fill(case["known"])
    if case.get("background"):
        page.locator("#q-background").fill(case["background"])  # Explore an idea
    if case.get("tol"):
        page.locator("#q-tol").select_option(case["tol"])  # Improve my code: how close the results must be
    start = time.time()
    page.locator("#run").click()
    log("started", depth)

    answered = []
    last = ""
    deadline = start + 60 * 60
    while time.time() < deadline:
        if page.locator("#result .verdict").count() and page.locator("#stop").is_hidden():
            break
        if page.locator(".clarify").count() and page.get_by_role("button", name="Continue").count():
            answered.append(page.locator(".clarify").inner_text())
            log("ask-first questions (keeping the default answers):\n" + answered[-1][:800])
            page.get_by_role("button", name="Continue").click()
        status = page.locator("#run-status").inner_text() if page.locator("#run-status").count() else ""
        steps = page.evaluate("() => [...document.querySelectorAll('ol.steps-live li')].map(li => li.innerText.replace(/\\s+/g,' ').slice(0,160)).join(' | ')")
        cur = (status + " :: " + steps)[-400:]
        if cur != last:
            log(cur)
            last = cur
        if page.locator("#run").is_visible() and page.locator("#stop").is_hidden() and time.time() - start > 20 and not page.locator(".clarify").count():
            if page.locator("#result .verdict").count() or "rror" in status:
                break
        time.sleep(5)
    elapsed = time.time() - start
    log(f"finished after {elapsed / 60:.1f} min")

    if page.get_by_text("How this was made").count():
        page.get_by_text("How this was made").first.click()
    data = page.evaluate("""() => {
      const q = s => document.querySelector(s);
      const txt = s => (q(s)?.innerText || '');
      const calls = [...document.querySelectorAll('.calls > details')].map(d => ({
        label: d.querySelector('summary')?.innerText,
        prompt: d.querySelectorAll('pre.raw')[0]?.textContent,
        reply: d.querySelectorAll('pre.raw')[1]?.textContent }));
      const steps = [...document.querySelectorAll('.res-details ol.steps-live li, ol.steps-live.done li')].map(li => li.innerText);
      return { verdict: txt('.verdict-line'), sub: txt('.verdict-sub'), alert: txt('.verdict-alert'),
               status: txt('#run-status'), code: [...document.querySelectorAll('.code-view')].map(c => c.innerText),
               result_text: txt('#result'), steps, calls,
               ratings: [...document.querySelectorAll('.rating')].map(r => r.innerText.replace(/\\n+/g, ': ')),
               warning: txt('.warning-box'), summary: txt('.idea-summary'),
               works: [...document.querySelectorAll('[id^="work-"]')].map(li => ({ text: li.textContent.replace(/\\s+/g, ' ').trim().slice(0, 400), url: li.querySelector('a')?.href || '' })),
               literature_map: document.querySelectorAll('.lit-svg').length };
    }""")
    data.update({"depth": depth, "elapsed_min": round(elapsed / 60, 1), "answered": answered,
                 "assets": assets, "console": console[-60:]})
    json.dump(data, open(out_path, "w", encoding="utf-8"), indent=1, ensure_ascii=False)
    page.screenshot(path=out_path.replace(".json", ".png"), full_page=True)
    log("verdict:", data["verdict"], "|", data["sub"])
    browser.close()
