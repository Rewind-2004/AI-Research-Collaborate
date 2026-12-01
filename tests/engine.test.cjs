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

  // Held-out check: the scale test failed on the buggy code, but the fixer saw only its category.
  assert.deepEqual(result.heldOut, ['test_scale_milliseconds']);
  const fixPrompt = model.seen.find(s => s.step === 'fix').user;
  assert.ok(!fixPrompt.includes('0.001') && !fixPrompt.includes('test_scale_milliseconds'), 'held-out test must not reach the fixer');
  assert.match(fixPrompt, /Checks you cannot see also fail.*very different scales/);
  assert.ok(result.results.find(r => r.name === 'test_scale_milliseconds').heldOut);
  // Test strength ran on the final code.
  assert.ok(result.strength.total >= 5 && result.strength.caught >= result.strength.total - 2, JSON.stringify(result.strength));
  assert.ok(events.includes('Measure test strength'));
});

test('held-out choice: a quarter of the AI tests, scale and property first, never your own case', () => {
  assert.deepEqual(Pipeline.chooseHeldOut(['test_known_a', 'test_hand_b', 'test_edge_c']), []);
  assert.deepEqual(Pipeline.chooseHeldOut(['test_known_a', 'test_hand_b', 'test_edge_c', 'test_property_d']), ['test_property_d']);
  assert.deepEqual(Pipeline.chooseHeldOut(['test_hand_1', 'test_scale_2', 'test_edge_3', 'test_property_4', 'test_hand_5', 'test_scale_6', 'test_edge_7', 'test_hand_8', 'test_hand_9']), ['test_scale_2', 'test_scale_6', 'test_property_4']);
});

test('weak tests make the result need attention even when every check passes', async () => {
  const model = scriptedModel({
    spec: [SPEC], code: [fence(RIGHT)],
    tests: [fence('def test_hand_runs():\n    integrate([0, 1], [1, 1])')],
    review: [JSON.stringify({ findings: [] })],
  });
  const result = await Pipeline.writeCode({ task: 'Integrate readings.', depth: 'standard' }, { config: {}, llm: model, runner: nodeRunner() });
  assert.ok(result.results.every(r => r.status === 'pass'));
  assert.ok(result.strength.total >= 4 && result.strength.caught / result.strength.total < 0.5, JSON.stringify(result.strength));
  assert.equal(result.status, 'attention');
  assert.ok(result.strength.survived.some(m => /→/.test(m.description)));
});

const QSPEC = JSON.stringify({ ...JSON.parse(SPEC), questions: [{ question: 'Should times out of order be sorted first?', why: 'Unsorted times give negative widths.', default: 'No, raise an error', options: ['Sort them first'] }] });

test('clarify first: accepting the defaults costs no extra request', async () => {
  const model = scriptedModel({ spec: [QSPEC], code: [fence(RIGHT)], tests: [fence('def test_known_three_readings():\n    check_close(integrate([0, 1, 4], [0, 2, 2]), 7.0)')], review: [JSON.stringify({ findings: [] })] });
  let asked = null;
  const result = await Pipeline.writeCode({ task: 'Integrate readings.', depth: 'standard', askFirst: true },
    { config: {}, llm: model, runner: nodeRunner(), askUser: async questions => { asked = questions; return [null]; } });
  assert.equal(asked[0].default, 'No, raise an error');
  assert.deepEqual(asked[0].options, ['No, raise an error', 'Sort them first']);
  assert.equal(model.seen.filter(s => s.step === 'spec').length, 1);
  assert.equal(result.spec.answered[0].answer, 'No, raise an error');
  assert.match(model.seen.find(s => s.step === 'code').user, /Answers from the scientist:\n- Should times out of order be sorted first\? No, raise an error/);
});

test('clarify first: a changed answer re-plans, and every later step sees it', async () => {
  const model = scriptedModel({ spec: [QSPEC, SPEC], code: [fence(RIGHT)], tests: [fence('def test_known_three_readings():\n    check_close(integrate([0, 1, 4], [0, 2, 2]), 7.0)')], review: [JSON.stringify({ findings: [] })] });
  const result = await Pipeline.writeCode({ task: 'Integrate readings.', depth: 'standard', askFirst: true },
    { config: {}, llm: model, runner: nodeRunner(), askUser: async () => ['Sort them first'] });
  assert.equal(model.seen.filter(s => s.step === 'spec').length, 2);
  for (const step of ['code', 'tests', 'review']) assert.match(model.seen.find(s => s.step === step).user, /Sort them first/);
  assert.equal(result.spec.answered[0].isDefault, false);
});

test('clarify first is skipped when switched off', async () => {
  const model = scriptedModel({ spec: [QSPEC], code: [fence(RIGHT)], tests: [fence('def test_known_three_readings():\n    check_close(integrate([0, 1, 4], [0, 2, 2]), 7.0)')], review: [JSON.stringify({ findings: [] })] });
  let called = false;
  const result = await Pipeline.writeCode({ task: 'Integrate readings.', depth: 'standard', askFirst: false }, { config: {}, llm: model, runner: nodeRunner(), askUser: async () => { called = true; } });
  assert.equal(called, false);
  assert.equal(result.spec.questions[0].question, 'Should times out of order be sorted first?');
});

const RM_ORIGINAL = 'def running_mean(x, window):\n    """Mean of each run of `window` consecutive values."""\n    if window <= 0:\n        raise ValueError("window must be positive")\n    return [sum(x[i:i + window]) / window for i in range(len(x) - window + 1)]\n';
const RM_V1 = 'def running_mean(x, window):\n    if window <= 0:\n        raise ValueError("window must be positive")\n    total = sum(x[:window])\n    out = [total / window]\n    for i in range(window, len(x)):\n        total += x[i] - x[i - window]\n        out.append(total / window)\n    return out\n';
const RM_V2 = 'import math\n\ndef running_mean(x, window):\n    """Mean of each run of `window` consecutive values, in O(n) time."""\n    if window <= 0:\n        raise ValueError("window must be positive")\n    n = len(x)\n    if n < window:\n        return []\n    if not all(math.isfinite(v) for v in x):\n        # NaN or infinity would poison a running total, so sum each window directly.\n        return [sum(x[i:i + window]) / window for i in range(n - window + 1)]\n    total = sum(x[:window])\n    out = [total / window]\n    for i in range(window, n):\n        total += x[i] - x[i - window]\n        out.append(total / window)\n    return out\n';
const RM_CASES = 'import random\n\ndef cases():\n    random.seed(1)\n    return [\n        dict(args=([1.0, 2.0, 3.0, 4.0], 2), label="simple increasing"),\n        dict(args=([1.0, 2.0, float("nan"), 4.0, 5.0], 2), label="contains NaN"),\n        dict(args=([], 3), label="empty list"),\n        dict(args=([5.0], 1), label="single value, window 1"),\n        dict(args=([7.0, 8.0], 5), label="shorter than the window"),\n        dict(args=([1.0, 2.0], 0), label="window of zero"),\n        dict(args=([-1.5, 2.5, -3.5, 4.5], 3), label="negative values"),\n        dict(args=([1e-300, 1e-300, 1e-300], 2), label="tiny magnitudes"),\n        dict(args=([1e12, 1e12 + 1, 1e12 + 2], 2), label="large magnitudes"),\n        dict(args=([float("inf"), 1.0, 2.0], 2), label="contains infinity"),\n        dict(args=([random.uniform(-10, 10) for _ in range(50)], 7), label="random values"),\n    ]\n\ndef big_case():\n    random.seed(2)\n    return ([random.uniform(0, 1) for _ in range(20000)], 200)\n';
const RM_SPEC = JSON.stringify({ function: 'running_mean', signature: 'def running_mean(x, window)', summary: 'Mean of each window of consecutive values.', inputs: [{ name: 'x', meaning: 'values' }, { name: 'window', meaning: 'window length' }], returns: 'list of means', assumptions: [], questions: [] });

test('improve flow: original is the reference, held-out inputs stay hidden, speed and strength measured', async () => {
  const model = scriptedModel({ describe: [RM_SPEC], cases: [fence(RM_CASES)], improve: [fence(RM_V1)], improvefix: [fence(RM_V2)] });
  const result = await Pipeline.improveCode({ code: RM_ORIGINAL, goal: 'Make it fast for long recordings.', depth: 'standard', tolerance: '1e-9' }, { config: {}, llm: model, runner: nodeRunner() });
  assert.equal(result.mode, 'improve');
  assert.equal(result.code, RM_V2);
  assert.equal(result.status, 'passed', JSON.stringify(result.comparison.filter(c => c.status !== 'match')));
  assert.equal(result.comparison.length, 12);
  assert.deepEqual(result.comparison.filter(c => c.held).map(c => c.label), ['shorter than the window', 'contains infinity']);
  assert.equal(result.initial.filter(c => c.status !== 'match').length, 4);
  const fixPrompt = model.seen.find(s => s.step === 'improvefix').user;
  assert.match(fixPrompt, /contains NaN/);
  assert.match(fixPrompt, /cannot see also differ.*shorter than the window; contains infinity/);
  assert.ok(!fixPrompt.includes('[7.0, 8.0]') && !fixPrompt.includes('inf, 1.0'), 'held-out inputs must not reach the fixer');
  assert.ok(!model.seen.find(s => s.step === 'improve').user.includes('nan'), 'the rewriter never sees the inputs');
  assert.equal(result.speed.verdict, 'faster');
  assert.ok(result.speed.speedup > 2, JSON.stringify(result.speed));
  assert.ok(result.strength.total >= 6 && result.strength.caught / result.strength.total >= 0.5, JSON.stringify(result.strength));
});

test('improve flow: a rewrite that is not faster is flagged when speed was the goal', async () => {
  const model = scriptedModel({ describe: [RM_SPEC], cases: [fence(RM_CASES)], improve: [fence(RM_ORIGINAL.replace('Mean of each', 'Mean of every'))] });
  const result = await Pipeline.improveCode({ code: RM_ORIGINAL, goal: 'Make it faster.', depth: 'quick' }, { config: {}, llm: model, runner: nodeRunner() });
  assert.ok(result.comparison.every(c => c.status === 'match'));
  assert.notEqual(result.speed.verdict, 'faster');
  assert.equal(result.status, 'attention');
});

test('comparison catches in-place changes and different errors', async () => {
  const runner = nodeRunner();
  const bad = 'def running_mean(x, window):\n    x.sort()\n    if window <= 0:\n        raise ZeroDivisionError("no")\n    return [sum(x[i:i + window]) / window for i in range(len(x) - window + 1)]\n';
  const out = await runner.compare({ original: RM_ORIGINAL, code: bad, cases: 'def cases():\n    return [([3.0, 1.0, 2.0], 2), ([1.0], 0)]\n', func: 'running_mean' });
  assert.match(out.results[0].detail, /changes its inputs/);
  assert.match(out.results[1].detail, /original raised ValueError, the new version raised ZeroDivisionError/);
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
      : ollama ? { message: { content: '<think>hmm</think>hi' }, prompt_eval_count: 3, eval_count: 1, load_duration: 38.5e9 }
      : { choices: [{ message: { content: 'hi' } }], usage: { prompt_tokens: 3, completion_tokens: 1 } };
    return { ok: true, json: async () => data };
  };
  const a = await LLM.chat({ provider: 'anthropic', model: 'm', key: 'k' }, { system: 's', user: 'u' }, { fetchImpl: fakeFetch });
  const o = await LLM.chat({ provider: 'ollama', model: 'gemma4:26b', think: false }, { system: 's', user: 'u' }, { fetchImpl: fakeFetch });
  const g = await LLM.chat({ provider: 'openai', model: 'm', key: 'k' }, { system: 's', user: 'u' }, { fetchImpl: fakeFetch });
  assert.equal(a.text, 'hi'); assert.equal(o.text, 'hi'); assert.equal(g.text, 'hi');
  assert.equal(calls[0].init.headers['anthropic-dangerous-direct-browser-access'], 'true');
  assert.equal(calls[1].body.think, false);
  assert.equal(calls[1].body.keep_alive, '30m');
  assert.equal(o.loadSeconds, 38.5);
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

/* Lessons from the first runs with a small local model (gemma4:26b). */
const F2K_SPEC = JSON.stringify({ function: 'f_to_k', signature: 'def f_to_k(temps: list[float]) -> list[float]', summary: 'Fahrenheit to Kelvin.', inputs: [{ name: 'temps', meaning: 'temperatures', units: 'F' }], returns: 'temperatures in K', assumptions: [], questions: [] });
const F2K = 'def f_to_k(temps):\n    return [(t - 32) * 5 / 9 + 273.15 for t in temps]';

test('a checker that miscalculates cannot blame correct code: its calculation is evaluated in Python', async () => {
  const model = scriptedModel({
    spec: [F2K_SPEC],
    code: [fence(F2K)],
    // The test's expected value is wrong; the checker wrongly agrees with it in words, but its expression is right.
    tests: [fence('def test_known_freezing_boiling():\n    check_close(f_to_k([32, 212]), [273.15, 373.15])\n\ndef test_scale_large():\n    check_close(f_to_k([1e6])[0], 555593.15, rel=1e-7)')],
    judge: [JSON.stringify({ verdicts: [{ test: 'test_scale_large', expectation: 'right', work: '(1e6-32)*5/9+273.15 = 555593.15', expected_python: '(1e6 - 32) * 5 / 9 + 273.15', reason: 'standard formula' }] })],
    review: [JSON.stringify({ findings: [] })],
  });
  const result = await Pipeline.writeCode({ task: 'Convert Fahrenheit to Kelvin.', knownCase: '32 F is 273.15 K and 212 F is 373.15 K', depth: 'standard' }, { config: {}, llm: model, runner: nodeRunner() });
  assert.equal(result.status, 'passed');
  assert.equal(result.code.trim(), F2K, 'correct code is kept, no fix attempted');
  assert.deepEqual(result.removed.map(r => r.name), ['test_scale_large']);
  assert.match(result.removed[0].reason, /Evaluated exactly.*555810\.9277/);
  assert.match(result.removed[0].work, /Python: \(1e6 - 32\) \* 5 \/ 9 \+ 273\.15 = 555810\.927778/);
  assert.ok(!model.seen.some(s => s.step === 'fix'));
  // Each step is listed once in "How this was made".
  const ids = result.events.map(e => e.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.match(result.events.find(e => e.label === 'Check the failing tests').detail, /settled by evaluating/);
});

test('Python also confirms a right test the checker doubted, and a plain number is not taken as a calculation', async () => {
  const BAD = 'def f_to_k(temps):\n    return [(t - 32) * 9 / 5 + 273.15 for t in temps]';
  const model = scriptedModel({
    spec: [F2K_SPEC],
    code: [fence(BAD)],
    tests: [fence('def test_hand_body():\n    check_close(f_to_k([98.6])[0], 310.15)\n\ndef test_hand_zero():\n    check_close(f_to_k([0])[0], 255.372222222)')],
    judge: [JSON.stringify({ verdicts: [
      { test: 'test_hand_body', expectation: 'wrong', expected_python: '(98.6 - 32) * 5 / 9 + 273.15', reason: 'miscalculated' },
      { test: 'test_hand_zero', expectation: 'unsure', expected_python: '255.372222222', reason: 'not sure' },
    ] })],
    fix: [fence(F2K)],
    review: [JSON.stringify({ findings: [] })],
  });
  const result = await Pipeline.writeCode({ task: 'Convert Fahrenheit to Kelvin.', depth: 'standard' }, { config: {}, llm: model, runner: nodeRunner() });
  assert.equal(result.removed.length, 0, 'the body-temperature test is right and stays');
  assert.equal(result.code.trim(), F2K);
  assert.equal(result.status, 'passed');
});

test('pytest-style tests and bare asserts run; a misspelled function name in a test is repaired', async () => {
  const model = scriptedModel({
    spec: [F2K_SPEC],
    code: [fence(F2K)],
    tests: [fence([
      'import pytest',
      'def test_known_points():\n    assert f_to_k([32, 212]) == pytest.approx([273.15, 373.15])',
      'def test_edge_text():\n    with pytest.raises(TypeError):\n        f_to_k(["hot"])',
      'def test_hand_empty():\n    assert f_to_kk([]) == []',
      'def test_property_monotone():\n    a, b = f_to_k([10, 20])\n    assert a < b',
    ].join('\n\n'))],
    judge: [JSON.stringify({ verdicts: [] })],
    review: [JSON.stringify({ findings: [] })],
  });
  const events = [];
  const result = await Pipeline.writeCode({ task: 'Convert Fahrenheit to Kelvin.', knownCase: '32 F is 273.15 K', depth: 'standard' }, { config: {}, llm: model, runner: nodeRunner(), onEvent: e => events.push(e.label) });
  assert.deepEqual(result.removed, []);
  assert.equal(result.results.length, 4);
  assert.ok(result.results.every(r => r.status === 'pass'), JSON.stringify(result.results));
  assert.ok(events.includes('Repair the tests'));
});

test('a bare assert reports both values, so the checker and Python can use them', async () => {
  const runner = nodeRunner();
  const out = await runner.suite({ code: F2K, tests: 'def test_hand_a():\n    assert f_to_k([0])[0] == 255.0\n\ndef test_hand_b():\n    r = f_to_k([0])[0]\n    assert abs(r - 255.0) < 1e-6', files: {} });
  assert.match(out.results[0].message, /^got 255\.372\d*, expected 255\.0$/);
  assert.match(out.results[1].message, /^got 255\.372\d*, expected 255\.0 \(absolute tolerance 1e-06\)$/);
});

test('open questions are read in both forms models write them', () => {
  const text = '# OPEN QUESTION: zero or raise?\ndef test_a():\n    pass\n\n# OPEN QUESTIONS:\n# 1. What if sigmas contains zero?\n# 2. Should NaN propagate?\ndef test_b():\n    pass\n# OPEN QUESTION: # Should strings be rejected?';
  assert.deepEqual(Pipeline.openQuestions(text), ['zero or raise?', 'What if sigmas contains zero?', 'Should NaN propagate?', 'Should strings be rejected?']);
});

test('deep mode tells the checker when both independent versions gave the same result', async () => {
  const model = scriptedModel({
    spec: [F2K_SPEC],
    code: [fence(F2K)],
    tests: [fence('def test_known_freezing():\n    check_close(f_to_k([32])[0], 273.15)\n\ndef test_hand_hot():\n    check_close(f_to_k([100])[0], 300.0)')],
    judge: [JSON.stringify({ verdicts: [{ test: 'test_hand_hot', expectation: 'wrong', reason: '100 F is 310.93 K' }] })],
    review: [JSON.stringify({ findings: [] })],
  });
  const result = await Pipeline.writeCode({ task: 'Convert Fahrenheit to Kelvin.', knownCase: '32 F is 273.15 K', depth: 'deep' }, { config: {}, llm: model, runner: nodeRunner() });
  assert.match(model.seen.find(s => s.step === 'judge').user, /Two versions of the code, written separately from the request, both gave exactly this result/);
  assert.equal(result.status, 'passed');
});

/* A broken test file must not hide or be blamed on the code (second round of real-model runs). */
test('package detection reads each source on its own, so one broken test file cannot hide numpy', () => {
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'engine', 'runner-worker.js'), 'utf8');
  const importLines = new Function(src.match(/function importLines[\s\S]*?\n}\n/)[0] + '; return importLines;')();
  const code = 'import numpy as np\nfrom scipy.optimize import curve_fit\ndef f(x):\n    return np.sum(x)';
  const brokenTests = 'import pytest\ndef test_a(:\n    import pandas as pd, os.path\n    from . import local\n';
  assert.deepEqual(importLines([code, brokenTests]).split('\n').sort(), ['import numpy', 'import os', 'import pandas', 'import scipy']);
});

test('a test file with a syntax error is repaired first, then the code is fixed', async () => {
  const model = scriptedModel({
    spec: [F2K_SPEC],
    code: [fence('import not_a_real_module\n' + F2K)],
    tests: [fence('def test_known_freezing():\n    check_close(f_to_k([32])[0], 273.15)\n\ndef test_hand_body(:\n    pass'),
      fence('def test_known_freezing():\n    check_close(f_to_k([32])[0], 273.15)\n\ndef test_hand_body():\n    check_close(f_to_k([98.6])[0], 310.15)')],
    fix: [fence(F2K)],
    review: [JSON.stringify({ findings: [] })],
  });
  const events = [];
  const result = await Pipeline.writeCode({ task: 'Convert Fahrenheit to Kelvin.', knownCase: '32 F is 273.15 K', depth: 'standard' }, { config: {}, llm: model, runner: nodeRunner(), onEvent: e => events.push(e.label + ': ' + (e.detail || '')) });
  assert.ok(events.some(e => e.startsWith('Repair the tests')), events.join('\n'));
  assert.match(model.seen.filter(s => s.step === 'tests')[1].user, /syntax error/);
  assert.match(model.seen.find(s => s.step === 'fix').user, /No module named 'not_a_real_module'/);
  assert.equal(result.status, 'passed');
  assert.equal(result.code.trim(), F2K);
});

test('a fix that makes the code import is kept even when the tests then fail to load; the tests are repaired next', async () => {
  const model = scriptedModel({
    spec: [F2K_SPEC],
    code: [fence('import not_a_real_module\n' + F2K)],
    tests: [fence('BASE = undefined_constant\n\ndef test_known_freezing():\n    check_close(f_to_k([32])[0], 273.15)'),
      fence('def test_known_freezing():\n    check_close(f_to_k([32])[0], 273.15)')],
    fix: [fence(F2K)],
    review: [JSON.stringify({ findings: [] })],
  });
  const result = await Pipeline.writeCode({ task: 'Convert Fahrenheit to Kelvin.', knownCase: '32 F is 273.15 K', depth: 'standard' }, { config: {}, llm: model, runner: nodeRunner() });
  assert.equal(result.rounds[0].accepted, true);
  assert.equal(result.status, 'passed');
  assert.equal(result.code.trim(), F2K);
});

test('tests that still cannot load after a repair stop the run without spending fixes on the code', async () => {
  const broken = fence('def test_known_freezing(:\n    pass');
  const model = scriptedModel({ spec: [F2K_SPEC], code: [fence(F2K)], tests: [broken, broken], review: [JSON.stringify({ findings: [] })] });
  const result = await Pipeline.writeCode({ task: 'Convert Fahrenheit to Kelvin.', depth: 'standard' }, { config: {}, llm: model, runner: nodeRunner() });
  assert.equal(result.status, 'failed');
  assert.equal(result.loadStage, 'tests');
  assert.match(result.loadError, /syntax error/);
  assert.ok(!model.seen.some(s => s.step === 'fix'), 'the code is not "fixed" for the tests\' mistake');
});

test('exact float comparisons that differ only by rounding pass with a note; real differences still fail', async () => {
  const runner = nodeRunner();
  const out = await runner.suite({ code: 'def add(a, b):\n    return a + b\n\ndef pair():\n    return [1.0, 2.0]', files: {}, tests: [
    'def test_hand_rounding():\n    assert add(0.1, 0.2) == 0.3',
    'def test_hand_helper():\n    check_equal(add(0.1, 0.2), 0.3)',
    'def test_hand_real():\n    assert add(0.1, 0.2) == 0.31',
    'def test_hand_type():\n    assert pair() == (1.0, 2.0)',
    'def test_hand_tiny():\n    assert add(1e-20, 0.0) == 0.0',
  ].join('\n\n') });
  const by = Object.fromEntries(out.results.map(r => [r.name, r]));
  assert.equal(by.test_hand_rounding.status, 'pass');
  assert.match(by.test_hand_rounding.note, /floating-point rounding \(0\.30000000000000004 vs 0\.3\)/);
  assert.equal(by.test_hand_helper.status, 'pass');
  assert.equal(by.test_hand_real.status, 'fail');
  assert.equal(by.test_hand_type.status, 'fail');
  assert.match(by.test_hand_type.message, /\(list\), expected \(1\.0, 2\.0\) \(tuple\)/);
  assert.equal(by.test_hand_tiny.status, 'fail', 'a tiny value is not rounding noise around zero');
});

test('the fixer is told never to round results to make a check pass', () => {
  const req = require('../engine/prompts.js').fix({ task: 't', spec: JSON.parse(F2K_SPEC), codeText: F2K, failures: [], loadError: '', rejected: [], hidden: [] });
  assert.match(req.user, /Never round or truncate results to make a check pass/);
});
