"""The Manual tab (the copy-paste workbench) in Chromium. Provider responses are deterministic fixtures."""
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
review = {
    "lenses": [
        {"id": lens, "status": "watch", "evidence": "Only one sample series",
         "check": "Try a negative voltage"}
        for lens in ("validity", "testing", "repro", "reliability", "data", "alternatives")
    ],
    "actions": ["Rerun the independent check"],
    "options": [
        {"title": title, "assumptions": "Ordered samples", "tradeoffs": "Setup time",
         "requirements": "Known units", "check": "Compare with 7 V·s"}
        for title in ("Compare reference implementation", "Use explicit trapezoids")
    ],
}
steps = {"steps": [{"title": "Try a signed sample", "rationale": "The current branch uses a reference",
                    "check": "Integrate negative voltage", "outcomes": "A sign mismatch reveals a bug",
                    "risk": "Small sample size"}]}


def exercise(browser, origin):
    context = browser.new_context(viewport={"width": 1280, "height": 900})
    page = context.new_page()
    page.set_default_timeout(10000)
    errors, calls = [], []
    page.on("pageerror", lambda error: errors.append(str(error)))

    def respond(route):
        request = route.request
        headers = {"Access-Control-Allow-Origin": origin,
                   "Access-Control-Allow-Headers": "authorization, content-type",
                   "Access-Control-Allow-Methods": "POST, OPTIONS"}
        if request.method == "OPTIONS":
            route.fulfill(status=204, headers=headers)
            return
        assert request.headers.get("authorization") == "Bearer " + TOKEN
        messages = request.post_data_json["messages"]
        calls.append(json.loads(messages[-1]["content"]))
        value = steps if "selected_path" in calls[-1]["context"] else review
        route.fulfill(json={"choices": [{"message": {"content": json.dumps(value)}}]}, headers=headers)

    page.route(ENDPOINT, respond)
    page.goto(origin + "/#manual")
    expect(page.locator("#project-status")).to_contain_text("Worked example")
    expect(page.locator("#ai-review-result")).to_contain_text("written in advance")
    assert not calls
    # Step 1: a plain prompt built without any API; the researcher's check stays out (E10).
    expect(page.locator("#code-prompt")).to_have_value(re.compile(r"Integrate voltage samples.*Return only the code", re.S))
    expect(page.locator("#code-prompt")).not_to_have_value(re.compile(r"7 V·s|by hand"))
    page.locator("#build-prompt").click()
    expect(page.locator("#task-status")).to_contain_text("kept out of it on purpose")
    # Step 2: the local format check turns a problem into a re-ask prompt.
    page.locator("#code-input").fill("Here you go:\n```python\nrows = [(0, 0), (1, 2)]\ndef integrate(rows, *, time_unit):\n    return 0\n```")
    page.locator("#fc-func").fill("integrate")
    page.locator("#fc-inputs").fill("rows")
    page.locator("#run-format").click()
    expect(page.locator("#format-result")).to_contain_text("Do not create or overwrite rows")
    expect(page.locator("#reask-prompt")).to_have_value(re.compile(r"def integrate"))
    page.locator("#code-input").fill("def integrate(rows, *, time_unit):\n    return 0")
    page.locator("#run-format").click()
    expect(page.locator("#format-result")).to_contain_text("No format problem")
    expect(page.locator("#reask-output")).to_be_hidden()
    # Step 4: selecting the failed result yields a fix prompt with its exact output.
    expect(page.locator("#fix-output")).to_be_hidden()
    page.get_by_role("button", name="Result: Fixed step gave 3 V·s").click()
    expect(page.locator("#fix-prompt")).to_have_value(re.compile(r"My check failed:\n  AssertionError: .*returned 3\.0, expected 7\.0"))
    assert not calls
    page.locator("#t-api").click()
    page.locator("#ai-provider").select_option("anthropic")
    expect(page.locator("#ai-model")).to_have_value("claude-sonnet-5-5")
    page.locator("#ai-provider").select_option("custom")
    page.locator("#ai-endpoint").fill("https://lab.example/v1")
    page.locator("#ai-model").fill("lab-fixture")
    page.locator("#ai-key").fill(TOKEN)
    page.locator("#t-manual").click()
    page.locator("#brainstorm > summary").click()
    page.locator("#ai-verify").check()
    page.locator("#run-review").click()
    expect(page.locator("#ai-review-result")).to_contain_text(review["actions"][0])
    assert len(calls) == 2 and "draft" in calls[-1]
    page.get_by_role("button", name="Choose this approach").first.click()
    expect(page.locator("#selected-title")).to_have_text("Compare reference implementation")
    page.locator("#more-next > summary").click()
    page.locator("#run-steps").click()
    expect(page.locator("#ai-step-result")).to_contain_text("Try a signed sample")
    path = calls[-1]["context"]["selected_path"]
    assert [node["title"] for node in path] == ["Integrate irregular sensor measurements", "Compare reference implementation"]
    page.get_by_role("button", name="Add this next step").click()
    expect(page.locator("#selected-title")).to_have_text("Try a signed sample")
    assert TOKEN not in page.evaluate("JSON.stringify(localStorage)")
    page.reload()
    expect(page.locator("#selected-title")).to_have_text("Try a signed sample")
    expect(page.locator("#ai-key")).to_have_value("")
    page.on("dialog", lambda dialog: dialog.accept())
    page.locator("#delete-branch").click()
    expect(page.locator("#selected-title")).to_have_text("Compare reference implementation")
    page.set_viewport_size({"width": 390, "height": 844})
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
    other = context.new_page()
    other.goto(origin + "/#manual")
    other.on("dialog", lambda dialog: dialog.accept())
    other.locator("#delete-project").click()
    expect(other.locator("#project-status")).to_have_text("Project deleted.")
    page.locator("#f-question").fill("Preserve this unsaved research question")
    expect(page.locator("#project-status")).to_contain_text("deleted in another tab")
    page.evaluate("document.getElementById('more-next').open = true")   # closed again after the reload
    with page.expect_download() as download_event:
        page.locator("#download-branch").click()
    exported = download_event.value.path().read_text(encoding="utf-8")
    assert "Preserve this unsaved research question" in exported
    page.reload()
    expect(page.locator("#f-title")).to_have_value("")
    assert not errors, errors
    context.close()


def check_policy(browser, url):
    page = browser.new_page()
    page.goto(url)
    expect(page.locator("#project-status")).to_contain_text("Worked example")
    expect(page.locator(".app-top")).to_have_css("position", "sticky")
    policy = page.locator('meta[http-equiv="Content-Security-Policy"]').get_attribute("content")
    assert "script-src 'self'" in [directive.strip() for directive in policy.split(";")]
    # A harmless inline style is disallowed by the same policy that protects API settings.
    blocked = page.evaluate("""() => new Promise(resolve => {
        setTimeout(() => resolve('no policy violation reported'), 3000);
        document.addEventListener('securitypolicyviolation', event => resolve(event.effectiveDirective), { once: true });
        const style = document.createElement('style');
        style.textContent = 'body { --compass-policy-check: true; }';
        document.head.append(style);
    })""")
    assert blocked == "style-src-elem"
    page.close()


def check_official_provider(browser, origin, provider, endpoint):
    page = browser.new_page()
    received = []

    def respond(route):
        request = route.request
        headers = {"access-control-allow-origin": origin,
                   "access-control-allow-methods": "POST, OPTIONS",
                   "access-control-allow-headers": "authorization, content-type, x-api-key, anthropic-version, anthropic-dangerous-direct-browser-access"}
        if request.method == "OPTIONS":
            route.fulfill(status=204, headers=headers)
            return
        body = request.post_data_json
        received.append(body["model"])
        answer = json.dumps(review)
        if provider == "anthropic":
            assert request.headers["x-api-key"] == TOKEN
            assert request.headers["anthropic-dangerous-direct-browser-access"] == "true"
            reply = {"content": [{"type": "thinking", "thinking": "", "signature": "fixture"}, {"type": "text", "text": answer}]}
        else:
            assert request.headers["authorization"] == "Bearer " + TOKEN
            reply = {"choices": [{"message": {"content": answer}}]}
        route.fulfill(json=reply, headers=headers)

    page.route(endpoint, respond)
    page.goto(origin + "/#api")
    page.locator("#ai-provider").select_option(provider)
    page_model = page.locator("#ai-model").input_value()
    page.locator("#ai-key").fill(TOKEN)
    page.locator("#t-manual").click()
    page.locator("#brainstorm > summary").click()
    page.locator("#ai-verify").uncheck()
    page.locator("#run-review").click()
    expect(page.locator("#ai-review-result")).to_contain_text(review["actions"][0])
    assert received == [page_model]
    page.close()


if __name__ == "__main__":
    handler = functools.partial(SimpleHTTPRequestHandler, directory=ROOT)
    with ThreadingHTTPServer(("127.0.0.1", 0), handler) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch(executable_path=os.getenv("COMPASS_CHROME") or None)
            try:
                origin = f"http://127.0.0.1:{server.server_port}"
                check_policy(browser, origin)
                check_policy(browser, (ROOT / "index.html").as_uri())
                check_official_provider(browser, origin, "openai", "https://api.openai.com/v1/chat/completions")
                check_official_provider(browser, origin, "anthropic", "https://api.anthropic.com/v1/messages")
                exercise(browser, origin)
            finally:
                browser.close()
                server.shutdown()
    print("Browser guide steps, review, verification, branch, persistence and mobile checks passed.")
