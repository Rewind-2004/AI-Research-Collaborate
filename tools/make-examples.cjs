/* Builds engine/examples.js: the two example results shown before a model is connected.
   The model replies are scripted (written here, by hand); the code and tests really run, in the
   same Python harness the browser uses. Run: node tools/make-examples.cjs */
const fs = require('node:fs');
const path = require('node:path');
const Pipeline = require('../engine/pipeline.js');
const { nodeRunner, scriptedModel, fence } = require('../tests/helpers.cjs');

const writeInput = {
  task: 'Integrate voltage readings over time with the trapezoid rule, using the real timestamps. Inputs: t, times in seconds, and v, voltages in volts. Return the area in V·s.',
  knownCase: 'Readings (0 s, 0 V), (1 s, 2 V) and (4 s, 2 V) give 1 + 6 = 7 V·s.',
  depth: 'standard',
};
const writeModel = scriptedModel({
  spec: [JSON.stringify({
    function: 'integrate', signature: 'def integrate(t, v) -> float',
    summary: 'Area under the voltage curve, joining readings with straight lines and using each interval’s real width.',
    inputs: [{ name: 't', meaning: 'reading times', type: 'sequence of float', units: 's' }, { name: 'v', meaning: 'voltages at those times', type: 'sequence of float', units: 'V' }],
    returns: 'area in V·s (float)',
    assumptions: ['Readings are given in time order.', 'Fewer than two readings give an area of 0.'],
    questions: ['Should readings that arrive out of time order be sorted first, or rejected?'],
  })],
  code: [fence('def integrate(t, v):\n    """Trapezoid area under v(t)."""\n    total = 0.0\n    for i in range(1, len(t)):\n        total += (v[i] + v[i - 1]) / 2\n    return total')],
  tests: [fence([
    'import math',
    '',
    'def test_known_three_readings():\n    # the scientist\'s own case: 1 s x 1 V + 3 s x 2 V = 7 V s\n    check_close(integrate([0, 1, 4], [0, 2, 2]), 7.0)',
    'def test_hand_uniform_spacing():\n    # 1 s x 1 V + 1 s x 1 V = 2 V s\n    check_close(integrate([0, 1, 2], [1, 1, 1]), 2.0)',
    'def test_hand_two_steps():\n    # 1 s x 2 V + 1 s x 2 V = 4 V s\n    check_close(integrate([0, 1, 3], [2, 2, 2]), 4.0)',
    'def test_scale_milliseconds():\n    # 0.001 s x 1 V\n    check_close(integrate([0, 0.001], [1, 1]), 0.001)',
    'def test_scale_long_run():\n    # 3000 s x 1 V\n    check_close(integrate([0, 1000, 3000], [1, 1, 1]), 3000.0)',
    'def test_property_doubling_voltage_doubles_area():\n    t, v = [0, 0.5, 2.0, 2.2], [1.0, -0.5, 3.0, 2.0]\n    check_close(integrate(t, [2 * x for x in v]), 2 * integrate(t, v))',
    'def test_edge_mismatched_lengths():\n    check_raises(ValueError, integrate, [0, 1, 2], [1, 1])',
    'def test_edge_single_reading():\n    # OPEN QUESTION: should a single reading return 0 or raise an error?\n    check_close(integrate([0], [5]), 0.0)',
  ].join('\n\n'))],
  judge: [
    JSON.stringify({ verdicts: [
      { test: 'test_scale_milliseconds', expectation: 'right', work: 'width 0.001 s, mean 1 V, area 0.001 V·s', reason: 'One interval of 1 ms at 1 V.' },
      { test: 'test_scale_long_run', expectation: 'right', work: '1000 s x 1 V + 2000 s x 1 V = 3000 V·s', reason: 'Widths of 1000 s and 2000 s.' },
      { test: 'test_edge_mismatched_lengths', expectation: 'right', work: '3 times, 2 voltages', reason: 'Each time needs a voltage; a clear error is the safe behaviour.' },
    ] }),
    JSON.stringify({ verdicts: [{ test: 'test_hand_two_steps', expectation: 'wrong', work: '1 s x 2 V + 2 s x 2 V = 6 V·s', reason: 'The second interval is 2 s wide, so the area is 6 V·s, not 4.' }] }),
    JSON.stringify({ verdicts: [{ test: 'test_finding_1_1', expectation: 'unsure', work: 'times 0, 4, 1 are out of order', reason: 'The request does not say whether out-of-order readings should be rejected or sorted first.' }] }),
  ],
  fix: [fence('def integrate(t, v):\n    """Trapezoid area under v(t), using the real width of each interval."""\n    if len(t) != len(v):\n        raise ValueError(f"t has {len(t)} values but v has {len(v)}")\n    total = 0.0\n    for i in range(1, len(t)):\n        total += (t[i] - t[i - 1]) * (v[i] + v[i - 1]) / 2\n    return total')],
  review: [JSON.stringify({ findings: [
    { title: 'Out-of-order times give a wrong area', line: 6, category: 'data handling', severity: 'important', why: 'If a timestamp goes backwards, that interval has a negative width and silently subtracts area.', test: 'def test_finding():\n    # times 0, 4, 1: the 4 -> 1 step has width -3 s\n    check_raises(ValueError, integrate, [0, 4, 1], [0, 2, 2])' },
    { title: 'Precision loss when summing many readings', line: 7, category: 'numerics', severity: 'minor', why: 'Summing thousands of small areas could lose precision.', test: 'def test_finding():\n    # 1000 intervals of 1 s at 1 V = 1000 V s\n    check_close(integrate(list(range(1001)), [1.0] * 1001), 1000.0)' },
  ] })],
});

const checkInput = {
  code: 'import math\n\ndef remaining_fraction(t, half_life):\n    """Fraction of a radioactive sample left after time t."""\n    k = math.log10(2) / half_life\n    return math.exp(-k * t)\n',
  description: 'Fraction of a radioactive sample remaining after time t, given its half-life in the same units.',
  knownCase: 'After one half-life 0.5 remains; after two half-lives 0.25 remains.',
  depth: 'standard',
};
const checkModel = scriptedModel({
  describe: [JSON.stringify({
    function: 'remaining_fraction', signature: 'def remaining_fraction(t, half_life)',
    summary: 'Fraction of a radioactive sample left after time t: 0.5 raised to t divided by the half-life.',
    inputs: [{ name: 't', meaning: 'elapsed time', type: 'float', units: 'any time unit' }, { name: 'half_life', meaning: 'half-life of the isotope', type: 'float', units: 'same unit as t' }],
    returns: 'fraction remaining, between 0 and 1',
    assumptions: ['t and half_life are in the same unit.'],
    questions: [],
  })],
  tests: [fence([
    'import math',
    'def test_known_one_and_two_half_lives():\n    check_close(remaining_fraction(5730, 5730), 0.5)\n    check_close(remaining_fraction(2 * 5730, 5730), 0.25)',
    'def test_hand_no_time_passed():\n    # 0.5 ** 0 = 1\n    check_close(remaining_fraction(0, 3.0), 1.0)',
    'def test_scale_microseconds_and_billions_of_years():\n    check_close(remaining_fraction(2e-6, 1e-6), 0.25)\n    check_close(remaining_fraction(4.5e9, 4.5e9), 0.5)',
    'def test_property_waiting_twice_multiplies():\n    # f(a + b) = f(a) * f(b) for exponential decay\n    check_close(remaining_fraction(3.0, 2.0), remaining_fraction(1.0, 2.0) * remaining_fraction(2.0, 2.0))',
    'def test_property_decreases_with_time():\n    values = [remaining_fraction(t, 10.0) for t in (0, 1, 5, 20)]\n    check_true(all(a > b for a, b in zip(values, values[1:])), "fraction should fall as time passes")',
    '# OPEN QUESTION: what should happen for a negative elapsed time?',
  ].join('\n\n'))],
  judge: [
    JSON.stringify({ verdicts: [{ test: 'test_scale_microseconds_and_billions_of_years', expectation: 'right', work: '0.5^(2e-6/1e-6) = 0.25; 0.5^1 = 0.5', reason: 'Same rule at very different scales.' }] }),
    JSON.stringify({ verdicts: [{ test: 'test_finding_1_1', expectation: 'right', work: 'a half-life of 0 has no physical meaning', reason: 'A half-life must be positive; dividing by zero is not an answer.' }] }),
  ],
  fix: [
    fence('import math\n\ndef remaining_fraction(t, half_life):\n    """Fraction of a radioactive sample left after time t."""\n    k = math.log(2) / half_life\n    return math.exp(-k * t)\n'),
    fence('import math\n\ndef remaining_fraction(t, half_life):\n    """Fraction of a radioactive sample left after time t (same units for both)."""\n    if half_life <= 0:\n        raise ValueError("half_life must be positive")\n    k = math.log(2) / half_life\n    return math.exp(-k * t)\n'),
  ],
  review: [JSON.stringify({ findings: [
    { title: 'Zero or negative half-life is not rejected', line: 5, category: 'edge case', severity: 'important', why: 'A half-life of 0 crashes with ZeroDivisionError and a negative one returns growth instead of decay, without saying the input is invalid.', test: 'def test_finding():\n    check_raises(ValueError, remaining_fraction, 1.0, 0.0)\n    check_raises(ValueError, remaining_fraction, 1.0, -2.0)' },
  ] })],
});

function slim(result) {
  // Keep what the page shows; drop timestamps so the file is stable between builds.
  const copy = JSON.parse(JSON.stringify(result));
  for (const e of copy.events) { delete e.started; delete e.run; e.ms = Math.min(e.ms || 0, 50); }
  return copy;
}

(async () => {
  const write = await Pipeline.writeCode(writeInput, { config: { model: 'scripted' }, llm: writeModel, runner: nodeRunner() });
  const check = await Pipeline.checkCode(checkInput, { config: { model: 'scripted' }, llm: checkModel, runner: nodeRunner() });
  for (const [name, r] of [['write', write], ['check', check]]) {
    console.log(name, r.status, r.results.map(x => x.name + ':' + x.status).join(' '), 'removed', r.removed.map(x => x.name), 'findings', r.findings.map(f => f.title + ':' + f.verified + (f.fixed ? ':fixed' : '')));
  }
  const text = '/* Generated by tools/make-examples.cjs. Scripted model replies; real test runs. */\nglobalThis.CompassExamples = ' + JSON.stringify({ write: slim(write), check: slim(check) }) + ';\n';
  fs.writeFileSync(path.join(__dirname, '..', 'engine', 'examples.js'), text);
  console.log('wrote engine/examples.js', text.length, 'bytes');
})();
