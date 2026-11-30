const assert = require('node:assert/strict');
const test = require('node:test');

const { extractCode, formatCheck, reaskPrompt } = require('../checks.js');
const compass = require('../workbench.js');

test('the browser format check agrees with experiments/src/format_check.py on its own examples', () => {
  assert.equal(formatCheck('def f(x):\n    return x'), '');
  assert.match(formatCheck('x = 1', 'f'), /define the function `f`/);
  assert.match(formatCheck("df = pd.DataFrame({'a': [1]})\nresult = df.a.sum()", '', ['df']), /overwrite df/);
  assert.match(formatCheck('def f(:'), /not look like valid Python/);
});

test('brackets, quotes and comments are read the way Python reads them', () => {
  assert.equal(formatCheck('def f(x):\n    s = "(unclosed in a string"  # ) in a comment\n    return s', 'f'), '');
  assert.equal(formatCheck('def f():\n    """A docstring with ( and [\n    over two lines."""\n    return 1', 'f'), '');
  assert.match(formatCheck('def f():\n    return [1, 2', 'f'), /'\[' opened on line 2 is never closed/);
  assert.match(formatCheck('def f():\n    return (1]', 'f'), /closed by '\]' on line 2/);
  assert.match(formatCheck('def f():\n    return """open', 'f'), /triple-quoted string that starts on line 2/);
});

test('only top-level assignments to the named inputs count as overwriting data', () => {
  const inputs = ['t', 'counts'];
  assert.equal(formatCheck('def fit(t, counts):\n    t = t - t[0]\n    return t', 'fit', inputs), '');
  assert.equal(formatCheck('if t == counts:\n    pass', '', inputs), '');
  assert.match(formatCheck('t, counts = load()\ndef fit(t, counts):\n    return 1', 'fit', inputs), /overwrite counts, t/);
  assert.match(formatCheck('t: list = [0, 1]\n', '', inputs), /overwrite t/);
});

test('a reply with prose and several code blocks is checked on its last block', () => {
  const reply = 'Here is a sketch:\n```python\nx = (\n```\nFinal version:\n```python\ndef area(rows):\n    return 0\n```\nHope this helps.';
  assert.equal(extractCode(reply), 'def area(rows):\n    return 0');
  assert.equal(formatCheck(extractCode(reply), 'area'), '');
  assert.equal(formatCheck('   \n'), 'The answer contains no code.');
  const prompt = reaskPrompt(reply, 'Please define the function `integrate` with a `def` line.');
  assert.match(prompt, /Please define the function `integrate`/);
  assert.match(prompt, /def area\(rows\)/);
  assert.doesNotMatch(prompt, /Hope this helps/);
});

test('the step 1 prompt is plain and carries the independent check', () => {
  const brief = { title: 'Area', question: 'How much charge?', plan: 'Write integrate(rows, *, time_unit).', check: 'Trapezoids by hand: 1 + 6', expected: '7 V·s', stage: 'paper' };
  const prompt = compass.codePrompt(brief);
  assert.match(prompt, /^Goal: How much charge\?/);
  assert.match(prompt, /check your code independently.*Trapezoids by hand/s);
  assert.match(prompt, /It passes if: 7 V·s/);
  assert.match(prompt, /do not create example data/);
  assert.doesNotMatch(prompt, /review|perspective|lens/i);
  assert.doesNotMatch(compass.codePrompt({ ...brief, check: '', expected: '' }), /independently/);
});

test('a failed result yields a fix prompt with the exact output, and rounds are counted', () => {
  const project = compass.createProject({ title: 'Area', check: 'Hand check', expected: '7 V·s', stage: 'paper' });
  const add = (parent, node) => { project.map.nodes.push({ id: node.title, parent, ...node }); return node.title; };
  const decision = add('root', { kind: 'decision', title: 'Fixed step', note: 'Assume 1 s' });
  project.map.sel = decision;
  assert.equal(compass.fixPrompt(project), '');
  assert.equal(compass.failedRounds(project), 0);
  const first = add(decision, { kind: 'result', title: 'Run 1', note: 'Wrong', outcome: 'fail',
    message: 'AssertionError: returned 3.0, expected 7.0', verification: compass.captureVerification(project.brief) });
  project.map.sel = first;
  const prompt = compass.fixPrompt(project);
  assert.match(prompt, /^My check failed:\n {2}AssertionError: returned 3\.0, expected 7\.0/);
  assert.match(prompt, /Check: Hand check\nExpected: 7 V·s/);
  assert.match(prompt, /keep its name and inputs/);
  const fix = add(first, { kind: 'decision', title: 'Use timestamps', note: 'Fix 1' });
  const second = add(fix, { kind: 'result', title: 'Run 2', note: 'Still wrong', outcome: 'fail' });
  project.map.sel = second;
  assert.equal(compass.failedRounds(project), 2);
  assert.match(compass.fixPrompt(project), /My check failed:\n {2}Still wrong/);
  const pass = add(second, { kind: 'result', title: 'Run 3', note: 'Right', outcome: 'pass' });
  project.map.sel = pass;
  assert.equal(compass.failedRounds(project), 0);
  assert.match(compass.handoff({ ...project, map: { ...project.map, sel: first } }), /Exact output:\n\n {4}AssertionError/);
});
