/* Engine tests: a scripted model plus the real Python runner (Pyodide in Node).
   They check the workflow's rules, not a model's skill: what each step may see, that wrong tests
   are removed instead of "fixed" into the code, that fixes cannot break passing checks, and that
   review findings count only when their test fails. */
const test = require('node:test');
const assert = require('node:assert/strict');
const Pipeline = require('../engine/pipeline.js');
const Context = require('../engine/context.js');
const LLM = require('../engine/llm.js');
const Ideas = require('../engine/ideas.js');

const { nodeRunner, scriptedModel, fence } = require('./helpers.cjs');
const SPEC = JSON.stringify({ function: 'integrate', signature: 'def integrate(t, v) -> float', summary: 'Trapezoid area under v(t) using the real timestamps.', inputs: [{ name: 't', meaning: 'times', units: 's' }, { name: 'v', meaning: 'voltages', units: 'V' }], returns: 'area in V*s', assumptions: ['t is sorted'], questions: [] });
const BUGGY = 'def integrate(t, v):\n    total = 0.0\n    for i in range(1, len(t)):\n        total += (v[i] + v[i - 1]) / 2\n    return total';
const RIGHT = 'def integrate(t, v):\n    if len(t) != len(v):\n        raise ValueError("t and v differ in length")\n    total = 0.0\n    for i in range(1, len(t)):\n        total += (t[i] - t[i - 1]) * (v[i] + v[i - 1]) / 2\n    return total';
const BROKE_OTHER = 'def integrate(t, v):\n    if len(t) < 2:\n        raise RuntimeError("too short")\n    total = 0.0\n    for i in range(1, len(t)):\n        total += (t[i] - t[i - 1]) * (v[i] + v[i - 1]) / 2\n    return total';
const TESTS = [
  'def test_known_three_readings():\n    check_close(integrate([0, 1, 4], [0, 2, 2]), 7.0)',
  'def test_hand_uniform_spacing():\n    # 1*(1+1)/2 + 1*(1+1)/2 = 2\n    check_close(integrate([0, 1, 2], [1, 1, 1]), 2.0)',
  'def test_scale_milliseconds():\n    check_close(integrate([0, 0.001], [1, 1]), 0.001)',
  'def test_property_wrong_expectation():\n    # (wrongly) expects the area of a unit square to be 2\n    check_close(integrate([0, 1], [1, 1]), 2.0)',
  'def test_edge_single_point():\n    # OPEN QUESTION: should a single reading return 0 or raise?\n    check_close(integrate([0], [5]), 0.0)',
].join('\n\n');
const KNOWN = 'readings (0 s, 0 V), (1 s, 2 V), (4 s, 2 V) give 7 V*s';

test('write flow: wrong test removed, code fixed, unconfirmed finding hidden, steps kept independent', async () => {
  const model = scriptedModel({
    spec: [SPEC],
    code: [fence(BUGGY)],
    tests: [fence(TESTS)],
    judge: [JSON.stringify({ verdicts: [
      { test: 'test_scale_milliseconds', expectation: 'right', work: '0.001*(1+1)/2', reason: 'trapezoid' },
      { test: 'test_property_wrong_expectation', expectation: 'wrong', work: '1*(1+1)/2 = 1', reason: 'the area is 1, not 2' },
    ] })],
    fix: [fence(RIGHT)],
    review: [JSON.stringify({ findings: [
      { title: 'Unsorted times give negative widths', line: 6, category: 'edge case', severity: 'important', why: 'claims a bug', test: 'def test_x():\n    check_close(integrate([0, 2], [1, 1]), 2.0)' },
      { title: 'Rename variables', line: 1, category: 'style', severity: 'minor', why: 'style', test: 'def test_y():\n    pass' },
    ] })],
  });
  const events = [];
  const result = await Pipeline.writeCode({ task: 'Integrate voltage readings over time with the trapezoid rule.', knownCase: KNOWN, depth: 'standard' },
    { config: {}, llm: model, runner: nodeRunner(), onEvent: e => events.push(e.label) });

  assert.equal(result.status, 'passed');
  assert.equal(result.code.trim(), RIGHT);
  assert.deepEqual(result.removed.map(r => r.name), ['test_property_wrong_expectation']);
  assert.ok(result.results.every(r => r.status === 'pass'));
  assert.equal(result.results.length, 4);
  assert.equal(result.rounds.filter(r => r.accepted).length, 1);
  assert.deepEqual(result.openQuestions, ['should a single reading return 0 or raise?']);
  // The style finding is filtered out; the remaining one passes on the code, so it is not confirmed.
  assert.equal(result.findings.length, 1);
  assert.equal(result.findings[0].verified, 'not confirmed');

  // Independence rules.
  const codePrompts = model.seen.filter(s => s.step === 'code' || s.step === 'spec');
  assert.ok(codePrompts.every(s => !s.user.includes('7 V*s') && !s.user.includes('test_')), 'code writer must not see the known case or tests');
  const testPrompts = model.seen.filter(s => s.step === 'tests' || s.step === 'judge');
  assert.ok(testPrompts.every(s => !s.user.includes('total +=')), 'test writer and checker must not see the code');
  assert.ok(model.seen.find(s => s.step === 'tests').user.includes(KNOWN), 'test writer gets the known case');
  assert.ok(events.includes('Verify the review findings'));
});

test('a wrong AI test that passed only on the buggy code cannot block a correct fix', async () => {
  const model = scriptedModel({
    spec: [SPEC],
    code: [fence(BUGGY)],
    tests: [fence('def test_known_three_readings():\n    check_close(integrate([0, 1, 4], [0, 2, 2]), 7.0)\n\ndef test_hand_two_steps():\n    # wrong on purpose: 1*2 + 2*2 is 6, not 4\n    check_close(integrate([0, 1, 3], [2, 2, 2]), 4.0)')],
    fix: [fence(RIGHT)],
    judge: [JSON.stringify({ verdicts: [{ test: 'test_hand_two_steps', expectation: 'wrong', work: '1 s x 2 V + 2 s x 2 V = 6 V s', reason: 'expected 4 ignores the 2 s gap' }] })],
    review: [JSON.stringify({ findings: [] })],
  });
  const result = await Pipeline.writeCode({ task: 'Integrate readings.', knownCase: KNOWN, depth: 'standard' }, { config: {}, llm: model, runner: nodeRunner() });
  assert.equal(result.code.trim(), RIGHT);
  assert.equal(result.status, 'passed');
  assert.deepEqual(result.removed.map(r => r.name), ['test_hand_two_steps']);
  assert.match(result.removed[0].reason, /passed only on the earlier/);
});

test('a fix that breaks a passing check is rejected and the previous code kept', async () => {
  const model = scriptedModel({
    spec: [SPEC],
    code: [fence(BUGGY)],
    tests: [fence('def test_known_three_readings():\n    check_close(integrate([0, 1, 4], [0, 2, 2]), 7.0)\n\ndef test_edge_single_point():\n    check_close(integrate([0], [5]), 0.0)')],
    fix: [fence(BROKE_OTHER)],
  });
  const result = await Pipeline.writeCode({ task: 'Integrate readings.', knownCase: KNOWN, depth: 'quick' }, { config: {}, llm: model, runner: nodeRunner() });
  assert.equal(result.status, 'attention');
  assert.equal(result.code.trim(), BUGGY);
  assert.equal(result.rounds.length, 1);
  assert.equal(result.rounds[0].accepted, false);
  assert.match(result.rounds[0].reason, /broke single point/);
});

test('a confirmed review finding is fixed only through a failing test', async () => {
  const LOOSE = 'def integrate(t, v):\n    total = 0.0\n    for i in range(1, len(t)):\n        total += (t[i] - t[i - 1]) * (v[i] + v[i - 1]) / 2\n    return total';
  const model = scriptedModel({
    spec: [SPEC],
    code: [fence(LOOSE)],
    tests: [fence('def test_known_three_readings():\n    check_close(integrate([0, 1, 4], [0, 2, 2]), 7.0)')],
    review: [JSON.stringify({ findings: [{ title: 'Mismatched lengths are silently truncated', line: 3, category: 'data handling', severity: 'important', why: 'zip-like loop ignores extra values', test: 'def test_f():\n    check_raises(ValueError, integrate, [0, 1, 2], [1, 1])' }] })],
    judge: [JSON.stringify({ verdicts: [{ test: 'test_finding_1_1', expectation: 'right', work: 'lengths differ', reason: 'request implies paired readings' }] })],
    fix: [fence(RIGHT)],
  });
  const result = await Pipeline.writeCode({ task: 'Integrate paired readings.', depth: 'standard' }, { config: {}, llm: model, runner: nodeRunner() });
  assert.equal(result.findings[0].verified, 'confirmed');
  assert.equal(result.findings[0].fixed, true);
  assert.equal(result.code.trim(), RIGHT);
  assert.equal(result.status, 'passed');
});

test('check flow: reads the user code, tests it without showing the body to the test writer', async () => {
  const model = scriptedModel({
    describe: [SPEC],
    tests: [fence('def test_known_three_readings():\n    check_close(integrate([0, 1, 4], [0, 2, 2]), 7.0)')],
    fix: [fence(RIGHT)],
    review: [JSON.stringify({ findings: [] })],
  });
  const result = await Pipeline.checkCode({ code: BUGGY, description: 'Area under voltage over time; readings are irregular.', knownCase: KNOWN, depth: 'standard' },
    { config: {}, llm: model, runner: nodeRunner() });
  assert.equal(result.mode, 'check');
  assert.equal(result.original.trim(), BUGGY);
  assert.equal(result.code.trim(), RIGHT);
  assert.equal(result.status, 'passed');
  assert.ok(!model.seen.find(s => s.step === 'tests').user.includes('total +='));
});

test('check flow on a script without functions runs it once and says how to make it testable', async () => {
  const model = scriptedModel({});
  const result = await Pipeline.checkCode({ code: 'print(sum([1, 2, 3]))' }, { config: {}, llm: model, runner: nodeRunner() });
  assert.equal(result.script.ok, true);
  assert.match(result.script.stdout, /6/);
  assert.match(result.notice, /function/);
});

test('project context: the map lists signatures and data columns; only chosen files are read', async () => {
  const files = [
    { path: 'proj/analysis/fit.py', size: 120, text: '"""Decay fits."""\ndef fit_decay(df, *, t0=0.0) -> tuple:\n    return 1, 2\n\ndef _private():\n    pass\n' },
    { path: 'proj/data/counts.csv', size: 40, text: 't_s,counts\n0,100\n1,61\n2,37\n3,22\n' },
    { path: 'proj/.git/config', size: 10, text: 'x' },
    { path: 'proj/fig.png', size: 5000, text: null },
  ];
  const entries = Context.buildMap(files);
  const map = Context.mapText(entries);
  assert.match(map, /def fit_decay\(df, \*, t0=0\.0\) -> tuple/);
  assert.match(map, /t_s,counts/);
  assert.doesNotMatch(map, /_private|\.git/);
  assert.match(map, /fig\.png .*not text/);
  const ctx = Context.gather(files, ['proj/data/counts.csv']);
  assert.equal(ctx[0].note, 'first lines only');
  const run = Context.runFiles(files, ['proj/data/counts.csv']);
  assert.deepEqual(Object.keys(run).sort(), ['proj/analysis/fit.py', 'proj/data/counts.csv']);

  const model = scriptedModel({
    select: [JSON.stringify({ files: [{ path: 'proj/analysis/fit.py', why: 'defines fit_decay' }, { path: 'not/there.py', why: 'made up' }] })],
    spec: [JSON.stringify({ function: 'half_life', signature: 'def half_life(df)', summary: 'Half-life from the decay fit.', inputs: [], returns: 'seconds', assumptions: [], questions: [] })],
    code: [fence('from analysis.fit import fit_decay\nimport math\n\ndef half_life(df):\n    A, tau = fit_decay(df)\n    return tau * math.log(2)')],
    tests: [fence('def test_hand_uses_fit():\n    check_close(half_life(None), 2 * 0.6931471805599453)')],
    review: [JSON.stringify({ findings: [] })],
  });
  const result = await Pipeline.writeCode({ task: 'Half-life from fit_decay.', depth: 'standard', files: files.map(f => ({ ...f, path: f.path.replace(/^proj\//, '') })) },
    { config: {}, llm: model, runner: nodeRunner() });
  // The made-up path was ignored, the real module was importable inside the runner.
  assert.deepEqual(result.context.map(f => f.path), []);
  assert.equal(result.status, 'passed');
});

test('test-file helpers split, drop and label tests', () => {
  const text = 'import math\n\n# hand check\ndef test_hand_a():\n    x = 1\n\n    check_close(x, 1)\n\ndef helper():\n    return 2\n\ndef test_edge_b():\n    pass\n';
  assert.deepEqual(Object.keys(Pipeline.testSources(text)), ['test_hand_a', 'test_edge_b']);
  assert.match(Pipeline.testSources(text).test_hand_a, /# hand check/);
  const kept = Pipeline.withoutTests(text, ['test_hand_a']);
  assert.doesNotMatch(kept, /test_hand_a|hand check/);
  assert.match(kept, /def helper/);
  assert.equal(Pipeline.readable('test_scale_large_tau'), 'large tau');
  assert.equal(Pipeline.kindOf('test_known_case'), 'known');
});

test('model transport: JSON extraction, code extraction and provider URLs', () => {
  assert.deepEqual(LLM.extractJson('<think>{"no": 1}</think>Sure! ```json\n{"a": {"b": "}"}}\n``` done'), { a: { b: '}' } });
  assert.throws(() => LLM.extractJson('no json here'));
  assert.equal(LLM.extractCode('Here:\n```python\nx = 1\n```\nand ```python\ndef long():\n    return 2\n```'), 'def long():\n    return 2\n');
  assert.equal(LLM.target({ provider: 'ollama', endpoint: 'http://localhost:11434/v1' }).url, 'http://localhost:11434/api/chat');
  assert.equal(LLM.target({ provider: 'custom', endpoint: 'https://x.example/v1' }).url, 'https://x.example/v1/chat/completions');
  assert.equal(LLM.target({ provider: 'gemini' }).kind, 'openai');
  assert.throws(() => LLM.target({ provider: 'custom', endpoint: 'http://remote.example/v1' }), /https/);
});

test('model transport sends the right request shape for each provider', async () => {
  const calls = [];
  const fakeFetch = async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body) });
    const anthropic = url.includes('anthropic');
    const ollama = url.includes('11434');
    const data = anthropic ? { content: [{ type: 'text', text: 'hi' }], usage: { input_tokens: 3, output_tokens: 1 } }
      : ollama ? { message: { content: '<think>hmm</think>hi' }, prompt_eval_count: 3, eval_count: 1 }
      : { choices: [{ message: { content: 'hi' } }], usage: { prompt_tokens: 3, completion_tokens: 1 } };
    return { ok: true, json: async () => data };
  };
  const a = await LLM.chat({ provider: 'anthropic', model: 'm', key: 'k' }, { system: 's', user: 'u' }, { fetchImpl: fakeFetch });
  const o = await LLM.chat({ provider: 'ollama', model: 'gemma4:26b', think: false }, { system: 's', user: 'u' }, { fetchImpl: fakeFetch });
  const g = await LLM.chat({ provider: 'openai', model: 'm', key: 'k' }, { system: 's', user: 'u' }, { fetchImpl: fakeFetch });
  assert.equal(a.text, 'hi'); assert.equal(o.text, 'hi'); assert.equal(g.text, 'hi');
  assert.equal(calls[0].init.headers['anthropic-dangerous-direct-browser-access'], 'true');
  assert.equal(calls[1].body.think, false);
  assert.equal(calls[1].init.headers.Authorization, undefined);
  assert.equal(calls[2].init.headers.Authorization, 'Bearer k');
  assert.ok(calls.every(c => c.init.credentials === 'omit'));
  await assert.rejects(LLM.chat({ provider: 'openai', model: 'm', key: '' }, { system: 's', user: 'u' }, { fetchImpl: fakeFetch }), /API key/);
});

test('idea flow: links come from the search, invented references are removed', async () => {
  const openAlexPage = { meta: { count: 1234 }, results: [
    { id: 'https://openalex.org/W1', display_name: 'Fitting exponential decays', publication_year: 2023, cited_by_count: 40, doi: 'https://doi.org/10.1/abc', abstract_inverted_index: { We: [0], fit: [1], decays: [2] }, authorships: [{ author: { display_name: 'A. Author' } }] },
    { id: 'https://openalex.org/W2', display_name: 'Detector dead time', publication_year: 2010, cited_by_count: 300, doi: null, abstract_inverted_index: null, authorships: [] },
  ] };
  const fetchImpl = async url => ({ ok: true, json: async () => openAlexPage, url });
  const model = scriptedModel({
    queries: [JSON.stringify({ restated: 'Estimate half-lives from noisy counts.', field: 'nuclear physics', queries: ['exponential decay fitting', 'dead time correction'], open_problem: null })],
    report: [JSON.stringify({ novelty: 'partly explored', prior_knowledge: 'strong', feasibility: 'good starting project', summary: 'Well studied.', warning: null,
      closest: [{ id: 'W1', relation: 'same fit' }, { id: 'W99', relation: 'invented' }], gaps: ['x'], reading: [{ id: 'W2', why: 'dead time' }], first_steps: ['simulate'], ask_yourself: ['which detector?'], coverage: 'only two queries' })],
  });
  const result = await Ideas.explore({ idea: 'Better half-life estimates from noisy detector counts' }, { config: {}, llm: model, fetchImpl });
  assert.equal(result.works.length, 2);
  assert.equal(result.works[0].abstract, 'We fit decays');
  assert.equal(result.works[0].url, 'https://doi.org/10.1/abc');
  assert.deepEqual(result.report.closest.map(c => c.id), ['W1']);
  assert.equal(result.report.dropped, 1);
  assert.equal(result.signals.counts[0].count, 1234);
  assert.ok(model.seen.find(s => s.step === 'report').user.includes('[W2] Detector dead time'));
});
