# Research Compass

Research Compass helps scientists review an AI-assisted coding task before relying on its results. An in-site AI review identifies scientific and engineering blind spots, compares alternative approaches and proposes next experiments from the evidence on the selected research branch.

## Try it

Open **index.html** or run **python -m http.server 8000** from this directory and visit localhost:8000. The first visit opens a labeled synthetic example with an authored review. Follow the two branches to see how a fixed sampling assumption changes a hand-checkable result from 7 V·s to 3 V·s.

1. Start a project and enter the research question, inputs, expected outputs and a way to check them. Leave an unknown check open for the model to suggest one.
2. Open **API settings**. Choose OpenAI or Anthropic and enter your model ID and personal key. For a compatible provider choose **Custom**, enter its HTTPS base URL (including its version prefix) or full chat completions URL, model ID and key. Check the displayed request destination.
3. Select **Run six-lens AI review**. Read the evidence behind each finding and its suggested check. The optional second request asks the model to challenge its first assessment against your brief. Use **Choose this approach** to add a decision, or enter a revised decision in the map.
4. Record a result with its observed outcome and evidence. Select **Suggest next steps with AI** on that branch. Compare the predicted outcomes and record the next step you choose. Download the selected path as Markdown to share it with a labmate.

## Data and deployment

The application runs on a static host, including GitHub Pages. It sends requests directly to the selected provider when you run an AI action. The key stays in page memory. Changing the provider or editing the custom URL clears the key. Your task, review outputs and map are saved in local browser storage. The provider receives the brief and, for branch suggestions, the selected path. Use data you can share with that provider. An HTTPS campus gateway must support browser CORS, bearer authentication and the OpenAI chat completions request/response format for custom mode. An institution-funded shared key belongs behind an authenticated institutional service.

## Evidence and development

[Course proposal, prior art and evaluation design](docs/proposal.md) · [Integration benchmark and public fixtures](benchmarks/time-series-integration/README.md)

Run the checks from the repository root:

    npm test
    python benchmarks/time-series-integration/check.py
    python -m unittest discover -s benchmarks/time-series-integration

The browser check in CI exercises the real page with intercepted provider requests. Model comparisons and the lab pilot are planned experiments.
