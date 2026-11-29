"""Run the static site in Chromium. Provider responses are deterministic fixtures."""
import functools
import json
import os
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
    page = browser.new_page(viewport={"width": 1280, "height": 900})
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
    page.goto(origin)
    expect(page.locator("#project-status")).to_contain_text("Worked example")
    expect(page.locator("#ai-review-result")).to_contain_text("written in advance")
    assert not calls
    page.locator("#ai-settings summary").click()
    page.locator("#ai-provider").select_option("custom")
    page.locator("#ai-endpoint").fill("https://lab.example/v1")
    page.locator("#ai-model").fill("lab-fixture")
    page.locator("#ai-key").fill(TOKEN)
    page.locator("#ai-verify").check()
    page.locator("#run-review").click()
    expect(page.locator("#ai-review-result")).to_contain_text(review["actions"][0])
    assert len(calls) == 2 and "draft" in calls[-1]
    page.get_by_role("button", name="Choose this approach").first.click()
    expect(page.locator("#selected-title")).to_have_text("Compare reference implementation")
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
    assert not errors, errors
    page.close()


if __name__ == "__main__":
    handler = functools.partial(SimpleHTTPRequestHandler, directory=ROOT)
    with ThreadingHTTPServer(("127.0.0.1", 0), handler) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch(executable_path=os.getenv("COMPASS_CHROME") or None)
            try:
                exercise(browser, f"http://127.0.0.1:{server.server_port}")
            finally:
                browser.close()
                server.shutdown()
    print("Browser review, verification, branch, persistence and mobile checks passed.")
