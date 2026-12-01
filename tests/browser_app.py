"""The assistant in Chromium: tabs, built-in examples, the API connection, project files, and full
runs with a scripted provider and real Python (Pyodide served from node_modules; run `npm ci` first)."""
import functools
import json
import os
import re
import threading
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
ENDPOINT = "https://lab.example/v1/chat/completions"
TOKEN = "browser-fixture-only"
fence = lambda code: "```python\n" + code + "\n```"

BUGGY = "from units import to_seconds\n\ndef integrate_ms(t_ms, v):\n    total = 0.0\n    for i in range(1, len(t_ms)):\n        total += (v[i] + v[i - 1]) / 2\n    return total"
RIGHT = "from units import to_seconds\n\ndef integrate_ms(t_ms, v):\n    total = 0.0\n    for i in range(1, len(t_ms)):\n        total += to_seconds(t_ms[i] - t_ms[i - 1]) * (v[i] + v[i - 1]) / 2\n    return total"
REPLIES = {
    "select": json.dumps({"files": [{"path": "units.py", "why": "defines to_seconds"}]}),
    "spec": json.dumps({"function": "integrate_ms", "signature": "def integrate_ms(t_ms, v) -> float", "summary": "Area under v(t) with times in milliseconds.",
                        "inputs": [{"name": "t_ms", "meaning": "times", "units": "ms"}, {"name": "v", "meaning": "voltages", "units": "V"}],
                        "returns": "V*s", "assumptions": ["times are sorted"], "questions": []}),
    "code": fence(BUGGY),
    "tests": fence("def test_known_three_readings():\n    check_close(integrate_ms([0, 1000, 4000], [0, 2, 2]), 7.0)\n\n"
                   "def test_scale_one_millisecond():\n    # 0.001 s x 1 V\n    check_close(integrate_ms([0, 1], [1, 1]), 0.001)"),
    "judge": json.dumps({"verdicts": [{"test": "test_scale_one_millisecond", "expectation": "right", "work": "0.001 s x 1 V", "reason": "1 ms at 1 V"}]}),
    "fix": fence(RIGHT),
    "review": json.dumps({"findings": []}),
    "queries": json.dumps({"restated": "Short half-lives from dead-time-corrected counts.", "field": "nuclear physics", "queries": ["dead time correction half-life"], "open_problem": None}),
    "report": json.dumps({"novelty": "partly explored", "prior_knowledge": "strong", "feasibility": "good starting project", "summary": "Dead-time corrections are well studied.",
                          "warning": None, "closest": [{"id": "W1", "relation": "same correction"}, {"id": "W99", "relation": "invented"}], "gaps": ["sub-second isotopes in teaching labs"],
                          "reading": [{"id": "W1", "why": "the standard correction"}], "first_steps": ["simulate counts with a known dead time"], "ask_yourself": ["Which isotope?"], "coverage": "one query"}),
}


def step_of(system):
    for key, mark in [("select", "choose which files"), ("spec", "precise Python function interface"), ("tests", "write tests for a Python function you cannot see"),
                      ("judge", "check whether failing tests expect"), ("fix", "fix Python code"), ("review", "review scientific Python"),
                      ("code", "write correct, readable Python"), ("queries", "check a research idea"), ("report", "assess a research idea"), ("ping", "single word OK")]:
        if mark in system:
            return key
    raise AssertionError("unexpected prompt: " + system[:80])


class Handler(SimpleHTTPRequestHandler):
    extensions_map = {**SimpleHTTPRequestHandler.extensions_map, ".mjs": "text/javascript", ".js": "text/javascript", ".wasm": "application/wasm"}

    def log_message(self, *args):
        pass


def run(browser, origin):
    context = browser.new_context(viewport={"width": 1360, "height": 900})
    context.add_init_script("globalThis.COMPASS_PYODIDE_INDEX = location.origin + '/node_modules/pyodide/';")
    page = context.new_page()
    page.set_default_timeout(15000)
    errors, prompts = [], []
    page.on("pageerror", lambda error: errors.append(str(error)))

    def provider(route):
        headers = {"Access-Control-Allow-Origin": origin, "Access-Control-Allow-Headers": "authorization, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS"}
        if route.request.method == "OPTIONS":
            route.fulfill(status=204, headers=headers)
            return
        assert route.request.headers.get("authorization") == "Bearer " + TOKEN
        body = route.request.post_data_json
        system, user = body["messages"][0]["content"], body["messages"][1]["content"]
        step = step_of(system)
        prompts.append((step, user))
        text = "OK" if step == "ping" else REPLIES[step]
        route.fulfill(json={"choices": [{"message": {"content": text}}], "usage": {"prompt_tokens": 100, "completion_tokens": 20}}, headers=headers)

    def openalex(route):
        route.fulfill(headers={"Access-Control-Allow-Origin": "*"}, json={"meta": {"count": 4321}, "results": [
            {"id": "https://openalex.org/W1", "display_name": "Dead-time losses in counting experiments", "publication_year": 1998, "cited_by_count": 250,
             "doi": "https://doi.org/10.1000/dead-time", "abstract_inverted_index": {"Counting": [0], "losses": [1]}, "authorships": [{"author": {"display_name": "R. Author"}}]}]})

    page.route(ENDPOINT, provider)
    page.route(re.compile(r"https://api\.openalex\.org/.*"), openalex)

    # First sight: what it does, where to start, and an example without any model.
    page.goto(origin)
    expect(page.locator("h1")).to_have_text("Write and check research code with AI")
    expect(page.locator("#conn-text")).to_have_text("No model connected")
    expect(page.locator("#assistant")).to_be_visible()
    expect(page.locator("#guide")).to_be_hidden()
    page.get_by_role("button", name="Example: check a decay formula").click()
    expect(page.locator("#result")).to_contain_text("Example result, prepared in advance")
    expect(page.locator(".verdict-line")).to_have_text("Your code failed 2 of 5 checks")
    page.get_by_role("button", name="What changed").click()
    expect(page.locator(".diff .add").filter(has_text="math.log(2)")).to_have_count(1)
    expect(page.locator(".diff .del").filter(has_text="math.log10(2)")).to_have_count(1)
    assert not prompts

    # Tabs: click, hash, back button and arrow keys.
    page.locator("#t-guide").click()
    expect(page.locator("#guide")).to_be_visible()
    expect(page.locator("#assistant")).to_be_hidden()
    page.go_back()
    expect(page.locator("#assistant")).to_be_visible()
    page.locator("#t-assistant").focus()
    page.keyboard.press("ArrowRight")
    expect(page.locator("#project")).to_be_visible()

    # Project: a brief and a file the code must use.
    page.locator("#p-name").fill("Detector study")
    page.locator("#p-files").set_input_files([
        {"name": "units.py", "mimeType": "text/x-python", "buffer": b"def to_seconds(ms):\n    return ms / 1000.0\n"},
        {"name": "counts.csv", "mimeType": "text/csv", "buffer": b"t_ms,v\n0,0\n1000,2\n"},
    ])
    expect(page.locator("#p-map")).to_contain_text("def to_seconds(ms)")
    expect(page.locator("#p-map")).to_contain_text("t_ms,v")

    # API: connect a provider and test it.
    page.locator("#t-api").click()
    page.locator("#ai-provider").select_option("custom")
    page.locator("#ai-endpoint").fill("https://lab.example/v1")
    page.locator("#ai-model").fill("lab-model")
    page.locator("#ai-key").fill(TOKEN)
    page.locator("#test-connection").click()
    expect(page.locator("#conn-status")).to_contain_text("Connected")
    expect(page.locator("#conn-text")).to_have_text("Connected: lab-model")

    # Write code: the whole loop, with real Python in the page.
    page.locator("#t-assistant").click()
    page.locator(".modes label", has_text="Write code").click()
    expect(page.locator('input[name="mode"][value="write"]')).to_be_checked()
    expect(page.locator("#project-chip")).to_contain_text("your project files (2)")
    page.locator("#q-task").fill("Integrate voltage readings with times in milliseconds, using to_seconds from units.py.")
    page.locator("#q-known").fill("Readings (0 ms, 0 V), (1000 ms, 2 V), (4000 ms, 2 V) give 7 V*s.")
    page.locator("#run").click()
    expect(page.locator(".verdict-line")).to_have_text("Passed all 2 checks", timeout=120000)
    expect(page.locator(".code-view")).to_contain_text("to_seconds(t_ms[i] - t_ms[i - 1])")
    expect(page.locator(".verdict-sub")).to_contain_text("1 fix applied")
    page.get_by_text("How this was made").click()
    expect(page.locator("#result")).to_contain_text("Read the project")
    expect(page.locator("#result")).to_contain_text("Using units.py")
    code_prompts = [u for s, u in prompts if s in ("code", "spec")]
    assert code_prompts and all("7 V*s" not in u for u in code_prompts), "the known case must stay out of the code prompt"
    assert any("def to_seconds" in u for s, u in prompts if s == "code"), "the chosen project file is read"
    assert all("total +=" not in u for s, u in prompts if s in ("tests", "judge")), "test writer and checker never see the code"
    with page.expect_download() as download:
        page.get_by_role("button", name="Download .py").click()
    assert "def integrate_ms" in download.value.path().read_text()

    # Explore an idea: links come from the search; an invented reference is removed.
    page.locator(".modes label", has_text="Explore an idea").click()
    expect(page.locator('input[name="mode"][value="idea"]')).to_be_checked()
    page.locator("#q-task").fill("Measure sub-second half-lives with a small teaching-lab detector.")
    page.locator("#run").click()
    expect(page.locator(".rating-value").nth(2)).to_have_text("good starting project", timeout=30000)
    link = page.get_by_role("link", name="Dead-time losses in counting experiments").first
    expect(link).to_have_attribute("href", "https://doi.org/10.1000/dead-time")
    page.get_by_text("Search details").click()
    expect(page.locator("#result")).to_contain_text("4321 matching papers")
    expect(page.locator("#result")).to_contain_text("did not return")

    # The key never reaches storage; the small screen does not scroll sideways.
    assert TOKEN not in page.evaluate("JSON.stringify(localStorage)")
    page.set_viewport_size({"width": 390, "height": 844})
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
    assert not errors, errors
    context.close()


if __name__ == "__main__":
    handler = functools.partial(Handler, directory=ROOT)
    with ThreadingHTTPServer(("127.0.0.1", 0), handler) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch(executable_path=os.getenv("COMPASS_CHROME") or None)
            try:
                run(browser, f"http://127.0.0.1:{server.server_port}")
            finally:
                browser.close()
                server.shutdown()
    print("Assistant tabs, examples, connection, project files, write and idea runs passed.")
