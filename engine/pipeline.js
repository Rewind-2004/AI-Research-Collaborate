/* The assistant's workflow for code. Each step follows a practice from our experiments or from
   published methods (see docs/methods.md):
     1. pick the project files the task touches (repository-map style context);
     2. turn the request into an interface: name, inputs, units, assumptions;
     3. write the code and, separately, the tests; neither writer sees the other's output;
     4. format check, then run every test in the browser;
     5. when an AI-written test fails, a checker that cannot see the code decides whether the
        test's expected value is right; wrong tests are removed, unclear ones go to the person;
     6. fix with the exact failing results, at most N rounds; a fix is kept only if it passes
        everything the previous version passed (no regressions);
     7. review: every finding must come with a test, and only findings whose test fails are shown
        as confirmed;
     8. test strength: plant small mistakes in the final code and count how many the checks catch.
   Some AI-written tests are held out: the fixer never sees them, so it cannot tailor the code to
   them. Before writing, the planner may ask up to three questions (each with a default).
   "Improve my code" uses the original code as the reference instead of tests.
   Dependencies are injected so the workflow can be tested without a model or a browser. */
(() => {
  'use strict';
  const isNode = typeof module !== 'undefined' && module.exports;
  const Prompts = isNode ? require('./prompts.js') : globalThis.CompassPrompts;
  const Context = isNode ? require('./context.js') : globalThis.CompassContext;
  const Checks = isNode ? require('../checks.js') : globalThis.CompassChecks;
  const LLM = isNode ? require('./llm.js') : globalThis.CompassLLM;

  const DEPTH = {
    quick: { label: 'Quick', fixRounds: 1, judge: false, lenses: [], candidates: 1, mutants: 6 },
    standard: { label: 'Standard', fixRounds: 2, judge: true, lenses: ['general'], candidates: 1, mutants: 10 },
    deep: { label: 'Deep', fixRounds: 3, judge: true, lenses: ['science', 'numerics'], candidates: 2, mutants: 16 },
  };
  const TOLERANCE = {
    exact: { label: 'exactly equal', rel: 0, abs: 0 },
    '1e-12': { label: 'within 1e-12 (relative)', rel: 1e-12, abs: 1e-15 },
    '1e-9': { label: 'within 1e-9 (relative)', rel: 1e-9, abs: 1e-12 },
    '1e-6': { label: 'within 1e-6 (relative)', rel: 1e-6, abs: 1e-9 },
  };
  /* What the fixer is told about a held-out check: its category, never its inputs or values. */
  const HIDDEN_HINT = { scale: 'behaviour at very different scales', property: 'a law that must hold for any valid input', hand: 'a small case worked out by hand', edge: 'an edge case such as empty, zero, negative or missing values', other: 'another check' };
  const HOLD_RANK = { scale: 0, property: 1, hand: 2, edge: 3, other: 4 };
  const FAILING = new Set(['fail', 'error', 'timeout']);
  const KIND_LABEL = { known: 'Your check', hand: 'Worked by hand', scale: 'Different scales', property: 'Must always hold', edge: 'Edge case', finding: 'Review finding', other: 'Other check' };

  /* ---------- test file helpers ---------- */

  /* Split a test file into top-level blocks; comments directly above a def stay with it. */
  function blocks(text) {
    const lines = String(text).split('\n');
    const out = [];
    let current = { name: null, lines: [] };
    let pendingComments = [];
    const flush = () => { if (current.lines.length) out.push(current); };
    for (const line of lines) {
      const def = /^(?:async\s+)?def\s+(\w+)/.exec(line);
      const topLevel = /^\S/.test(line);
      if (topLevel && /^#/.test(line)) { pendingComments.push(line); continue; }
      if (def || (topLevel && !/^(\)|\]|\})/.test(line))) {
        flush();
        current = { name: def ? def[1] : null, lines: [...pendingComments, line] };
        pendingComments = [];
      } else {
        if (pendingComments.length) { current.lines.push(...pendingComments); pendingComments = []; }
        current.lines.push(line);
      }
    }
    if (pendingComments.length) current.lines.push(...pendingComments);
    flush();
    return out.map(b => ({ name: b.name, text: b.lines.join('\n').replace(/\s+$/, '') }));
  }
  function testSources(text) {
    const map = {};
    for (const b of blocks(text)) if (b.name && b.name.startsWith('test_')) map[b.name] = b.text;
    return map;
  }
  function withoutTests(text, names) {
    const drop = new Set(names);
    return blocks(text).filter(b => !drop.has(b.name)).map(b => b.text).join('\n\n') + '\n';
  }
  /* "# OPEN QUESTION: ..." comments from the test writer. Models also write the heading alone and
     list the questions on the comment lines below it, often numbered; both forms are read. */
  function openQuestions(text) {
    const lines = String(text).split('\n');
    const clean = q => q.replace(/^[#\s]+/, '').replace(/^(\d+[.)]|[-*\u2022])\s*/, '').trim();
    const out = [];
    lines.forEach((line, i) => {
      const m = line.match(/#\s*OPEN QUESTIONS?\s*:?\s*(.*)$/i);
      if (!m) return;
      const same = clean(m[1]);
      if (same) { out.push(same); return; }
      const below = [];
      for (let j = i + 1; j < lines.length && j <= i + 4 && /^\s*#/.test(lines[j]); j++) if (clean(lines[j])) below.push(clean(lines[j]));
      const asks = below.filter(q => q.includes('?'));
      out.push(...(asks.length ? asks : below.slice(0, 1)));
    });
    return [...new Set(out)];
  }
  function readable(name) {
    return name.replace(/^test_(known|hand|scale|property|edge|finding)_?/, '').replace(/_/g, ' ').trim() || name;
  }
  function kindOf(name) {
    const m = /^test_(known|hand|scale|property|edge|finding)/.exec(name);
    return m ? m[1] : 'other';
  }
  const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;
  function validIdentifier(name) { return typeof name === 'string' && /^[A-Za-z_]\w*$/.test(name); }

  function validateSpec(s) {
    if (!s || !validIdentifier(s.function)) return 'a valid "function" name';
    if (typeof s.signature !== 'string' || !s.signature.includes(s.function + '(')) return 'a "signature" that contains the function name';
    return true;
  }
  function normalizeSpec(s) {
    const spec = { ...s };
    spec.signature = spec.signature.trim().replace(/:\s*$/, '');
    if (!/^(async\s+)?def\s/.test(spec.signature)) spec.signature = 'def ' + spec.signature;
    for (const key of ['inputs', 'assumptions', 'questions']) if (!Array.isArray(spec[key])) spec[key] = [];
    spec.questions = spec.questions.map(q => {
      if (typeof q === 'string') return q.trim() ? { question: q.trim(), why: '', default: '', options: [] } : null;
      if (!q || typeof q.question !== 'string' || !q.question.trim()) return null;
      const options = Array.isArray(q.options) ? q.options.filter(o => typeof o === 'string' && o.trim()).map(o => o.trim()) : [];
      const fallback = typeof q.default === 'string' ? q.default.trim() : '';
      if (fallback && !options.includes(fallback)) options.unshift(fallback);
      return { question: q.question.trim(), why: typeof q.why === 'string' ? q.why.trim() : '', default: fallback, options: options.slice(0, 4) };
    }).filter(Boolean).slice(0, 3);
    return spec;
  }

  /* Hold out about a quarter of the AI-written tests (at most 3), preferring scale and property
     checks, never the scientist's own case. Needs at least 3 AI tests to hold any out. */
  function chooseHeldOut(names) {
    const ai = names.filter(n => kindOf(n) !== 'known' && kindOf(n) !== 'finding');
    if (ai.length < 3) return [];
    const count = Math.min(3, Math.ceil(ai.length / 4));
    return ai.map((n, i) => [n, i]).sort((a, b) => (HOLD_RANK[kindOf(a[0])] - HOLD_RANK[kindOf(b[0])]) || a[1] - b[1]).slice(0, count).map(x => x[0]);
  }

  /* ---------- arithmetic by Python, not by the model ---------- */

  // "got 555810.92, expected 555593.15 (relative tolerance 1e-07, absolute 0)" from check_close,
  // pytest.approx or a bare assert (the harness writes all three the same way).
  const NUM = '(-?(?:\\d+\\.?\\d*|\\.\\d+)(?:e[-+]?\\d+)?)';
  function gotExpected(message) {
    const m = new RegExp('got ' + NUM + ', expected ' + NUM, 'i').exec(String(message || ''));
    if (!m) return null;
    const rel = Number((/relative tolerance ([\d.e+-]+)/i.exec(message) || [])[1]);
    const abs = Number((/absolute(?: tolerance)? ([\d.e+-]+)/i.exec(message) || [])[1]);
    return { got: Number(m[1]), expected: Number(m[2]), rel: Math.max(Number.isFinite(rel) ? rel : 1e-6, 1e-9), abs: Number.isFinite(abs) ? abs : 0 };
  }
  function near(a, b, tol) {
    return Math.abs(a - b) <= Math.max(tol.rel * Math.max(Math.abs(a), Math.abs(b)), tol.abs, 1e-12);
  }
  function recomputeScript(expressions) {
    const numpy = expressions.some(e => /\b(np|numpy)\./.test(e));
    return ['import json, math', numpy ? 'import numpy as np' : '',
      'env = {k: getattr(math, k) for k in dir(math) if not k.startswith("_")}',
      numpy ? 'env.update(np=np, numpy=np)' : '', 'env["math"] = math', 'out = []',
      'for text in json.loads(' + JSON.stringify(JSON.stringify(expressions)) + '):',
      '    try:',
      '        value = float(eval(text, {"__builtins__": {"abs": abs, "min": min, "max": max, "sum": sum, "round": round, "len": len, "float": float, "int": int, "pow": pow}}, env))',
      '        out.append(value if math.isfinite(value) else None)',
      '    except Exception:',
      '        out.append(None)',
      'print("RC_RECOMPUTE " + json.dumps(out))'].filter(Boolean).join('\n');
  }
  const PLAIN_NUMBER = /^\s*[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?\s*$/i;

  /* The checker's own arithmetic is the weak point with small models: it can recompute a value
     wrongly and blame correct code. Its calculation, written as a Python expression, is evaluated
     exactly; when the result settles the question, that decides the verdict. */
  async function settleByPython(runner, verdicts, failures) {
    const items = verdicts.map(v => ({ v, f: failures.find(f => f.name === v.test) }))
      .map(x => ({ ...x, nums: x.f && !x.f.relation && gotExpected(x.f.message), expr: String(x.v.expected_python || '').trim() }))
      .filter(x => x.nums && x.expr && !PLAIN_NUMBER.test(x.expr) && x.expr.length < 400);
    if (!items.length || !runner) return 0;
    const r = await runner.script(recomputeScript(items.map(x => x.expr)), {});
    const line = String((r && r.stdout) || '').split('\n').find(l => l.startsWith('RC_RECOMPUTE '));
    if (!line) return 0;
    const values = JSON.parse(line.slice(13));
    let settled = 0;
    items.forEach((x, i) => {
      const value = values[i];
      if (typeof value !== 'number') return;
      const { got, expected } = x.nums;
      const show = Number(value.toPrecision(12));
      x.v.computed = value;
      x.v.work = [x.v.work, `Python: ${x.expr} = ${show}`].filter(Boolean).join('\n');
      // Expected exactly 0, got a tiny number: near() cannot tell the two apart, but if the checker's
      // own formula gives the code's tiny number (relatively), exact 0 is not reachable in floating point.
      // (Real run: the checker answered "right" while writing that 3.12e-14 was a precision error.)
      if (x.f.near_zero && expected === 0 && got !== 0 && Math.abs(value - got) <= 1e-9 * Math.abs(got)) {
        if (x.v.expectation !== 'wrong') settled += 1;
        x.v.expectation = 'wrong';
        x.v.reason = `Evaluated exactly, the checker's own formula gives ${show}, the same tiny number the code returned: floating-point arithmetic does not reach exactly 0 here, so demanding exactly 0 is the test's mistake.`;
      } else if (near(value, got, x.nums) && !near(value, expected, x.nums)) {
        if (x.v.expectation !== 'wrong') settled += 1;
        x.v.expectation = 'wrong';
        x.v.reason = `Evaluated exactly, the checker's own calculation gives ${show}: the code's ${got}, not the test's ${expected}.`;
      } else if (near(value, expected, x.nums) && !near(value, got, x.nums)) {
        if (x.v.expectation !== 'right') settled += 1;
        x.v.expectation = 'right';
        x.v.reason = `Evaluated exactly, the checker's own calculation gives ${show}, as the test expects; the code returned ${got}.`;
      }
    });
    return settled;
  }

  /* What the checker should know about a failure beyond its message (the harness flags both). */
  function failureNote(r) {
    return [r.note,
      r.relation ? 'Both values in this comparison were computed by the function under test: the test checks a relation between two results, not an expected number.' : '',
      r.near_zero ? 'The test expects exactly 0 and the code returned a tiny number. Decide whether that is floating-point rounding for inputs of this size (then demanding exactly 0 is the test\'s mistake) or a real error.' : '',
    ].filter(Boolean).join(' ');
  }

  /* A fix that makes a check pass by rounding, or by snapping a result to a value it is close to,
     hides the difference instead of explaining it (a real run added
     `if math.isclose(r, 0.0, abs_tol=1e-14): return 0.0`, which turns a true 1e-15 into 0).
     Such a fix is not used. Comments are ignored, since fixers often mention rounding in them. */
  const FITTING = [
    /\b(?:np|numpy)\.(?:round|around)\s*\(|(?<![\w.])round\s*\(/g,
    /\bisclose\s*\([^()]*,\s*0(?:\.0*)?\s*[,)]/g,
    /\bif\s+(?:np\.)?abs\s*\([^()]*\)\s*<=?\s*[\d.]+e-?\d+\s*:\s*(?:\n\s*)?return\s+0/g,
  ];
  function fitsTheChecks(before, after) {
    const count = (text, re) => (String(text || '').replace(/#.*$/gm, '').match(re) || []).length;
    return FITTING.some(re => count(after, re) > count(before, re));
  }
  const FITTING_REASON = 'it rounded a result or snapped it to a nearby value to make a check pass';

  /* ---------- the run ---------- */

  function createRun(deps) {
    const { config, runner, signal, onEvent = () => {} } = deps;
    const llm = deps.llm || LLM;
    const usage = { calls: 0, input: 0, output: 0 };
    const events = [];
    let seq = 0;

    // A step is emitted when it starts and again when it ends; it is listed once.
    function emit(event) {
      if (event.id == null) event.id = ++seq;
      if (!events.includes(event)) events.push(event);
      onEvent(event, events);
    }
    function aborted() { if (signal && signal.aborted) throw new DOMException('Stopped', 'AbortError'); }
    function tally(u) { usage.calls += 1; usage.input += u.input || 0; usage.output += u.output || 0; }

    async function step(label, fn, info = {}) {
      aborted();
      const event = { id: ++seq, label, status: 'running', ...info, started: Date.now() };
      emit(event);
      try {
        const result = await fn(event);
        Object.assign(event, { status: event.status === 'running' ? 'done' : event.status, ms: Date.now() - event.started });
        emit(event);
        return result;
      } catch (error) {
        Object.assign(event, { status: 'failed', detail: error.message, ms: Date.now() - event.started });
        emit(event);
        throw error;
      }
    }
    function skip(label, detail) { emit({ id: ++seq, label, status: 'skipped', detail }); }

    async function ask(event, request, kind = 'text', validate) {
      aborted();
      const record = { prompt: request.system + '\n\n---\n\n' + request.user };
      event.calls = (event.calls || []).concat(record);
      if (kind === 'json') {
        const r = await llm.chatJson(config, request, { signal }, validate);
        tally(r.usage);
        record.reply = r.text;
        return r.value;
      }
      const r = await llm.chat(config, request, { signal });
      tally(r.usage);
      record.reply = r.text;
      return r.text;
    }

    async function runSuite(code, tests, files, label) {
      return step(label, async event => {
        const out = await runner.suite({ code, tests, files });
        if (!out.load.ok) {
          event.detail = out.load.stage === 'tests' ? 'The tests could not be loaded.' : 'The code could not be loaded.';
          event.status = 'failed';
        } else {
          const passed = out.results.filter(r => r.status === 'pass').length;
          event.detail = `${passed} of ${out.results.length} checks passed`;
          if (passed < out.results.length) event.status = 'warn';
        }
        event.run = out;
        return out;
      });
    }

    return { step, skip, ask, runSuite, usage, events, emit, aborted, runner };
  }

  async function chooseContext(run, input) {
    const files = input.files || [];
    if (!files.length) {
      run.skip('Read the project', 'No project files added. Add a folder in the Project tab so new code matches the rest of your project.');
      return { context: [], runFiles: {}, dataNotes: '', chosen: [] };
    }
    const entries = Context.buildMap(files);
    const known = new Set(entries.map(e => e.path));
    const chosen = await run.step('Read the project', async event => {
      const value = await run.ask(event, Prompts.selectFiles({ task: input.task, project: input.project, fileMap: Context.mapText(entries, 12000, input.graph) }), 'json',
        v => Array.isArray(v && v.files) ? true : 'a "files" list');
      const picked = value.files.filter(f => f && known.has(f.path)).slice(0, 6);
      // Bring along what the picked files depend on (seen in the code), so nothing they import is missed.
      const extra = Context.withDependencies(picked.map(f => f.path), input.graph).filter(f => known.has(f.path));
      const all = picked.map(f => ({ ...f, by: 'model' })).concat(extra.map(f => ({ ...f, by: 'map' })));
      event.detail = all.length ? 'Using ' + picked.map(f => f.path).join(', ') + (extra.length ? ` (plus ${extra.map(f => f.path).join(', ')}, which ${extra.length === 1 ? 'they depend' : 'they depend'} on)` : '') : 'No project file is needed for this task.';
      event.files = all;
      return all;
    });
    const paths = chosen.map(f => f.path);
    return { context: Context.gather(files, paths), runFiles: Context.runFiles(files, paths), dataNotes: Context.dataNotes(files, paths), chosen };
  }

  async function writeTests(run, input, spec, dataNotes) {
    return run.step('Write independent tests', async event => {
      const reply = await run.ask(event, Prompts.tests({ task: input.task, project: input.project, spec, knownCase: input.knownCase, dataNotes }));
      const tests = LLM.extractCode(reply);
      const names = Object.keys(testSources(tests));
      if (!names.length) throw new Error('The model did not return any test functions. Try again or use a stronger model.');
      event.detail = `${names.length} tests written without seeing the code` + (input.knownCase && !names.some(n => n.startsWith('test_known')) ? '. Your own check was not included; it will be added as a question.' : '');
      return tests;
    });
  }

  async function writeCode(run, input, spec, ctx, variant) {
    return run.step(variant ? 'Write a second, independent version' : 'Write the code', async event => {
      const request = Prompts.code({ task: input.task, project: input.project, context: ctx.context, spec, variant });
      let code = LLM.extractCode(await run.ask(event, request));
      const problem = Checks.formatCheck(code, spec.function, []);
      if (problem) {
        event.detail = 'Format check: ' + problem + ' Asked once more.';
        code = LLM.extractCode(await run.ask(event, { system: request.system, user: Checks.reaskPrompt(code, problem), maxTokens: request.maxTokens }));
      } else event.detail = 'Format check passed';
      return code;
    });
  }

  /* Fewer than half of at least four planted mistakes caught: a pass says little. */
  function weak(strength) { return Boolean(strength && strength.total >= 4 && strength.caught / strength.total < 0.5); }

  /* Ask the scientist the planner's questions before any code is written. Accepting every
     default costs nothing; a changed answer triggers one re-plan. */
  async function clarify(run, deps, input, spec, replan) {
    const questions = spec.questions || [];
    if (!questions.length || !input.askFirst || typeof deps.askUser !== 'function') return { input, spec };
    const answers = await run.step('Ask you first', async event => {
      event.status = 'waiting';
      event.detail = `${plural(questions.length, 'question')} before any code is written`;
      run.emit(event);
      const reply = await deps.askUser(questions, deps.signal);
      event.status = 'running';
      const list = questions.map((q, i) => {
        const given = reply && typeof reply[i] === 'string' ? reply[i].trim() : '';
        return { question: q.question, answer: given || q.default || 'no preference', isDefault: !given || given === q.default };
      });
      event.detail = list.map(a => `${a.question} ${a.answer}`).join(' | ');
      return list;
    });
    const next = { ...input, task: input.task + '\n\nAnswers from the scientist:\n' + answers.map(a => `- ${a.question} ${a.answer}`).join('\n'), clarifications: answers };
    if (answers.every(a => a.isDefault)) return { input: next, spec: { ...spec, questions: [], answered: answers } };
    const updated = await replan(next);
    return { input: next, spec: { ...updated, questions: [], answered: answers } };
  }

  function summarize(results) {
    const passed = new Set(results.filter(r => r.status === 'pass').map(r => r.name));
    return { passed, failing: results.filter(r => FAILING.has(r.status)), flaky: results.filter(r => r.status === 'flaky') };
  }

  /* Shared by "Write code" and "Check my code": run, triage, fix, review. */
  async function verify(run, input, state) {
    const depth = DEPTH[input.depth] || DEPTH.standard;
    const removed = [];       // tests removed because they were wrong or could not run
    const unsure = [];        // failing tests whose expected value the checker could not settle
    const verdicts = {};
    const rounds = [];
    let { code, tests } = state;
    let out = await run.runSuite(code, tests, state.runFiles, 'Run the tests');

    // A test file that does not load is repaired once (now, or as soon as the code itself loads), then the run continues.
    let testRepairs = 0;
    const repairTests = async () => {
      if (out.load.ok || out.load.stage !== 'tests' || testRepairs >= 1) return;
      testRepairs += 1;
      tests = await run.step('Repair the tests', async event => {
        const request = Prompts.tests({ task: input.task, project: input.project, spec: state.spec, knownCase: input.knownCase, dataNotes: state.dataNotes });
        request.user += '\n\nYour previous tests could not run:\n' + out.load.error + '\nReturn the complete corrected test file.';
        return LLM.extractCode(await run.ask(event, request));
      });
      out = await run.runSuite(code, tests, state.runFiles, 'Run the tests again');
    };
    await repairTests();

    // Held-out checks: chosen once, never shown to the fixer.
    const heldOut = new Set(chooseHeldOut(Object.keys(testSources(tests))));

    // Tests that crash inside their own code cannot judge anything: remove them.
    const dropBroken = () => {
      const broken = out.results.filter(r => r.status === 'broken');
      if (!broken.length) return;
      const sources = testSources(tests);
      for (const r of broken) removed.push({ name: r.name, kind: kindOf(r.name), reason: 'The check itself could not run: ' + r.message.split('\n').slice(-1)[0], source: sources[r.name] });
      tests = withoutTests(tests, broken.map(r => r.name));
      out = { ...out, results: out.results.filter(r => r.status !== 'broken') };
    };
    // A test that calls the function by a misspelled name (Python suggests the right one) is
    // repaired mechanically instead of being lost.
    const fn = state.spec && state.spec.function;
    const typos = out.load.ok && fn ? out.results.map(r => r.status === 'broken' && new RegExp(`name '(\\w+)' is not defined\\. Did you mean: '${fn}'\\?`).exec(r.message)).map((m, i) => m && { name: out.results[i].name, wrong: m[1] }).filter(Boolean) : [];
    if (typos.length) {
      const sources = testSources(tests);
      for (const t of typos) if (sources[t.name]) tests = tests.replace(sources[t.name], sources[t.name].replace(new RegExp(`\\b${t.wrong}\\b`, 'g'), fn));
      run.emit({ label: 'Repair the tests', status: 'done', detail: `Corrected a misspelled function name in ${typos.map(t => readable(t.name)).join(', ')}` });
      out = await run.runSuite(code, tests, state.runFiles, 'Run the tests again');
    }
    dropBroken();

    // Remove tests (from the file and from any result lists) and record why.
    const removeTests = (names, why, extra = {}) => {
      if (!names.length) return;
      const sources = testSources(tests);
      for (const name of names) removed.push({ name, kind: kindOf(name), reason: why(name), work: verdicts[name]?.work, source: sources[name], ...extra });
      tests = withoutTests(tests, names);
      const drop = new Set(names);
      out = { ...out, results: out.results.filter(r => !drop.has(r.name)) };
      return drop;
    };

    // Ask the checker, then settle what Python can: returns how many verdicts Python changed.
    const judgeTests = async (event, failures) => {
      const value = await run.ask(event, Prompts.judge({ task: input.task, spec: state.spec, failures, knownCase: input.knownCase }), 'json',
        v => Array.isArray(v && v.verdicts) ? true : 'a "verdicts" list');
      const list = value.verdicts.filter(v => v && v.test);
      let settled = 0;
      try { settled = await settleByPython(run.runner, list, failures); } catch { /* the model's verdict stands */ }
      for (const v of list) verdicts[v.test] = { ...v, nearZero: Boolean(failures.find(f => f.name === v.test)?.near_zero), codeAt: code };
      return settled;
    };

    // Which previously passing checks does a candidate break? AI-written tests that only passed on
    // the earlier, wrong code are sent to the checker first, so they cannot veto a correct fix.
    const regressions = async (next, extraNames = []) => {
      const before = summarize(out.results).passed;
      for (const n of extraNames) before.delete(n);
      const after = next.load.ok ? summarize(next.results).passed : new Set();
      let regressed = [...before].filter(n => !after.has(n));
      const suspects = regressed.filter(n => kindOf(n) !== 'known' && verdicts[n]?.expectation !== 'right');
      if (next.load.ok && suspects.length && depth.judge) {
        const sources = testSources(tests);
        await run.step('Check the tests the fix broke', async event => {
          await judgeTests(event, suspects.map(n => {
            const r = next.results.find(x => x.name === n) || {};
            return { name: n, source: sources[n], message: r.message || '', relation: r.relation, near_zero: r.near_zero, note: failureNote(r) };
          }));
          const wrong = suspects.filter(n => verdicts[n]?.expectation === 'wrong');
          const dropped = removeTests(wrong, n => 'The test expected the wrong value; it passed only on the earlier, incorrect code. ' + (verdicts[n].reason || ''), { wrong: true });
          if (dropped) next.results = next.results.filter(r => !dropped.has(r.name));
          regressed = regressed.filter(n => !wrong.includes(n));
          event.detail = wrong.length ? `${plural(wrong.length, 'test')} had a wrong expected value and ${wrong.length === 1 ? 'was' : 'were'} removed` : 'The broken checks are right; the fix is rejected';
        });
      }
      return { regressed, before, after };
    };
    const initial = out.load.ok ? out.results.map(r => ({ name: r.name, status: r.status, message: r.message })) : [];

    let round = 0;
    let refusal = '';
    while (true) {
      run.aborted();
      // The tests, not the code, could not be loaded (even after a repair): changing the code cannot help.
      if (!out.load.ok && out.load.stage === 'tests') break;
      const loadError = out.load.ok ? '' : out.load.error;
      const { failing } = summarize(out.results);
      if (!loadError && !failing.length) break;

      // Decide which failures point at the code.
      let fixable = loadError ? [] : failing.filter(r => kindOf(r.name) === 'known' || r.status === 'timeout');
      // A test is judged once, and again (once) when:
      // - it now fails only by a tiny number where it expects 0 (after a fix, that is often
      //   rounding, and the fixer must not be asked to "repair" it);
      // - it compares two results of the code and still fails after the code was changed. A
      //   relation has no number Python can recompute, and on the first look the code was wrong
      //   anyway (real run: a gravity-scaling test with the ratio upside down, judged "right"
      //   before the fix, was left failing on correct code).
      const stale = r => r.relation && verdicts[r.name].codeAt !== code && !verdicts[r.name].again;
      const toJudge = loadError ? [] : failing.filter(r => !fixable.includes(r) && (!(r.name in verdicts) || (r.near_zero && !verdicts[r.name].nearZero) || stale(r)));
      if (toJudge.length && depth.judge) {
        const sources = testSources(tests);
        const passing = out.results.filter(r => r.status === 'pass').length;
        const again = new Set(toJudge.filter(r => r.name in verdicts).map(r => r.name));
        await run.step('Check the failing tests', async event => {
          const settled = await judgeTests(event, toJudge.map(r => ({ name: r.name, source: sources[r.name], message: r.message, relation: r.relation, near_zero: r.near_zero,
            note: [code === state.code && state.twin && state.twin.has(r.name) ? 'Two versions of the code, written separately from the request, both gave exactly this result.' : '', failureNote(r),
              again.has(r.name) && r.relation ? `This test was judged before the code was fixed (verdict: "${verdicts[r.name].reason || verdicts[r.name].expectation}"). The fixed code now passes ${passing} of ${out.results.length} checks, but this relation still fails with the values above. Work out the relation again from the request, with these numbers: is it stated the right way round?` : '',
            ].filter(Boolean).join(' ') })));
          for (const name of again) if (verdicts[name]) verdicts[name].again = true;
          const wrong = toJudge.filter(r => verdicts[r.name]?.expectation === 'wrong');
          for (const r of wrong) removed.push({ name: r.name, kind: kindOf(r.name), reason: 'The test expected the wrong value: ' + (verdicts[r.name].reason || ''), work: verdicts[r.name].work, source: sources[r.name], wrong: true });
          if (wrong.length) {
            tests = withoutTests(tests, wrong.map(r => r.name));
            out = { ...out, results: out.results.filter(r => !wrong.includes(r)) };
          }
          event.detail = `${toJudge.length - wrong.length} point at the code, ${wrong.length} had a wrong expected value` + (settled ? ` (${settled} settled by evaluating the checker's calculation in Python)` : '');
        });
      }
      if (!loadError) {
        const stillFailing = summarize(out.results).failing;
        // Your own check and timeouts always count against the code; an AI test counts unless the
        // checker found its expected value unclear (tests it found wrong were removed above).
        fixable = depth.judge
          ? stillFailing.filter(r => kindOf(r.name) === 'known' || r.status === 'timeout' || verdicts[r.name]?.expectation !== 'unsure')
          : stillFailing;
        for (const r of stillFailing) if (depth.judge && kindOf(r.name) !== 'known' && verdicts[r.name]?.expectation === 'unsure' && !unsure.some(u => u.name === r.name)) unsure.push({ name: r.name, title: readable(r.name), reason: verdicts[r.name].reason, work: verdicts[r.name].work });
        if (!fixable.length) break;
      }
      if (round >= depth.fixRounds) break;
      round += 1;

      const sources = testSources(tests);
      const failures = fixable.filter(r => !heldOut.has(r.name)).map(r => ({ name: r.name, source: sources[r.name], message: r.message }));
      const hidden = [...new Set(fixable.filter(r => heldOut.has(r.name)).map(r => HIDDEN_HINT[kindOf(r.name)]))];
      const candidate = await run.step(`Fix round ${round} of ${depth.fixRounds}`, async event => {
        const rejected = rounds.filter(r => !r.accepted && r.reason).map(r => r.reason);
        const reply = await run.ask(event, Prompts.fix({ task: input.task, spec: state.spec, codeText: code, failures, loadError, rejected, hidden }));
        const next = LLM.extractCode(reply);
        const problem = Checks.formatCheck(next, state.spec.function, []);
        if (problem) { event.detail = 'The fix failed the format check: ' + problem; event.status = 'warn'; return null; }
        if (fitsTheChecks(code, next)) { refusal = FITTING_REASON; event.detail = 'Not used: ' + FITTING_REASON; event.status = 'warn'; return null; }
        const heldCount = fixable.length - failures.length;
        event.detail = loadError ? 'Fixing the import error' : 'Fixing ' + [...failures.map(f => readable(f.name)), heldCount ? plural(heldCount, 'held-out check') + ' (shown only as a category)' : ''].filter(Boolean).join(', ');
        return next;
      });
      if (!candidate) { rounds.push({ round, accepted: false, reason: refusal || 'format check failed' }); refusal = ''; continue; }
      const next = await run.runSuite(candidate, tests, state.runFiles, `Run the tests after fix ${round}`);
      const { regressed, before, after } = await regressions(next);
      // A fix that makes the code import is progress even if the tests then fail to load: that is the tests' turn to be repaired.
      const nowImports = !out.load.ok && out.load.stage === 'code' && !next.load.ok && next.load.stage === 'tests';
      const improved = (!out.load.ok && next.load.ok) || nowImports || [...after].filter(n => !before.has(n)).length > 0;
      if ((next.load.ok && !regressed.length && improved) || nowImports) {
        rounds.push({ round, accepted: true, fixed: [...after].filter(n => !before.has(n)) });
        code = candidate; out = next; dropBroken();
        await repairTests();
      } else {
        rounds.push({ round, accepted: false, reason: regressed.length ? 'it broke ' + regressed.map(readable).join(', ') : 'it fixed nothing', code: candidate });
        run.emit({ label: `Kept the previous version`, status: 'warn', detail: 'The fix was rejected because ' + rounds.at(-1).reason + '.' });
      }
    }

    // Verified review: findings count only when their test fails on the code.
    let findings = [];
    if (depth.lenses.length && out.load.ok) {
      const passedNames = [...summarize(out.results).passed].map(readable);
      const raw = await Promise.all(depth.lenses.map((lens, i) => run.step(depth.lenses.length > 1 ? `Review for bugs (${lens})` : 'Review for bugs', async event => {
        const value = await run.ask(event, Prompts.review({ task: input.task, spec: state.spec, codeText: code, context: state.context, passed: passedNames, lens }), 'json',
          v => Array.isArray(v && v.findings) ? true : 'a "findings" list');
        const list = value.findings.filter(f => f && typeof f.title === 'string');
        event.detail = list.length ? `${list.length} possible problem${list.length > 1 ? 's' : ''} to verify` : 'No problems that change a result';
        return list.map((f, j) => ({ ...f, id: `test_finding_${i + 1}_${j + 1}` }));
      })));
      findings = raw.flat().filter(f => !/style|naming|docs?|comment|performance|refactor/i.test(f.category || ''));
      const withTests = findings.filter(f => typeof f.test === 'string' && /def\s+test_\w*\s*\(/.test(f.test));
      for (const f of findings) if (!withTests.includes(f)) Object.assign(f, { verified: 'no test', note: 'No test was given, so this was not checked.' });
      if (withTests.length) {
        const text = withTests.map(f => f.test.replace(/def\s+test_\w*\s*\(/, `def ${f.id}(`)).join('\n\n') + '\n';
        const check = await run.runSuite(code, text, state.runFiles, 'Verify the review findings');
        for (const f of withTests) {
          const r = check.results.find(x => x.name === f.id);
          f.result = r;
          f.verified = !check.load.ok ? 'not checked' : !r ? 'not checked' : r.status === 'pass' ? 'not confirmed' : r.status === 'broken' ? 'not checked' : 'confirmed';
        }
        // Confirmed findings are fixed only if their expected value holds up and rounds remain.
        let confirmed = withTests.filter(f => f.verified === 'confirmed');
        if (confirmed.length && depth.judge) {
          await run.step('Check the findings’ expected values', async event => {
            const value = await run.ask(event, Prompts.judge({ task: input.task, spec: state.spec, knownCase: input.knownCase, failures: confirmed.map(f => ({ name: f.id, source: f.test, message: f.result.message, note: failureNote(f.result) })) }), 'json',
              v => Array.isArray(v && v.verdicts) ? true : 'a "verdicts" list');
            for (const v of value.verdicts) {
              const f = confirmed.find(x => x.id === v?.test);
              if (f && v.expectation === 'wrong') Object.assign(f, { verified: 'not confirmed', note: 'Its test expected the wrong value: ' + (v.reason || '') });
              else if (f && v.expectation === 'unsure') f.note = 'The expected value depends on a choice only you can make: ' + (v.reason || '');
            }
            confirmed = confirmed.filter(f => f.verified === 'confirmed');
            event.detail = `${confirmed.length} finding${confirmed.length === 1 ? '' : 's'} confirmed`;
          });
        }
        const fixable = confirmed.filter(f => !f.note);
        if (fixable.length && round < depth.fixRounds) {
          round += 1;
          const candidate = await run.step(`Fix round ${round} of ${depth.fixRounds}`, async event => {
            event.detail = 'Fixing ' + fixable.map(f => f.title).join('; ');
            const next = LLM.extractCode(await run.ask(event, Prompts.fix({ task: input.task, spec: state.spec, codeText: code, failures: fixable.map(f => ({ name: f.id, source: f.test, message: f.result.message })) })));
            if (Checks.formatCheck(next, state.spec.function, [])) return null;
            if (fitsTheChecks(code, next)) { event.detail = 'Not used: ' + FITTING_REASON; event.status = 'warn'; return null; }
            return next;
          });
          if (candidate) {
            const allTests = tests + '\n\n' + fixable.map(f => f.test.replace(/def\s+test_\w*\s*\(/, `def ${f.id}(`)).join('\n\n') + '\n';
            const next = await run.runSuite(candidate, allTests, state.runFiles, `Run all checks after fix ${round}`);
            const { regressed, after } = await regressions(next);
            const solved = fixable.filter(f => after.has(f.id));
            if (next.load.ok && !regressed.length && solved.length) {
              code = candidate;
              out = { ...next, results: next.results.filter(r => !r.name.startsWith('test_finding')) };
              for (const f of solved) f.fixed = true;
              rounds.push({ round, accepted: true, fixed: solved.map(f => f.title) });
            } else {
              rounds.push({ round, accepted: false, reason: regressed.length ? 'it broke ' + regressed.map(readable).join(', ') : 'the findings still fail', code: candidate });
            }
          }
        }
      }
    } else if (!depth.lenses.length) run.skip('Review for bugs', 'Quick mode skips the review. Choose Standard or Deep to include it.');

    // A test removed as "wrong" that the final code passes was not wrong: the checker misjudged it
    // (in a real run it followed a mistaken answer, and once a symmetry test whose "expected" side
    // came from the code). It is put back, with no model involved.
    const restored = [];
    const doubted = removed.filter(r => r.wrong && r.source);
    if (doubted.length && out.load.ok && run.runner) {
      await run.step('Re-run the removed tests on the final code', async event => {
        const current = Object.keys(testSources(tests));
        const text = withoutTests(tests, current) + '\n\n' + doubted.map(r => r.source).join('\n\n') + '\n';
        const check = await run.runner.suite({ code, tests: text, files: state.runFiles });
        const back = check.load.ok ? doubted.filter(r => (check.results.find(x => x.name === r.name) || {}).status === 'pass') : [];
        for (const r of back) {
          removed.splice(removed.indexOf(r), 1);
          restored.push({ name: r.name, title: readable(r.name), reason: r.reason });
          tests = tests.trimEnd() + '\n\n' + r.source + '\n';
          out = { ...out, results: out.results.concat(check.results.filter(x => x.name === r.name)) };
        }
        event.detail = back.length
          ? `${plural(back.length, 'test')} judged wrong ${back.length === 1 ? 'passes' : 'pass'} on the final code, so ${back.length === 1 ? 'it was' : 'they were'} put back`
          : `${plural(doubted.length, 'removed test')} still ${doubted.length === 1 ? 'fails' : 'fail'} on the final code`;
      });
    }

    // Test strength: do the checks notice small planted mistakes in the final code?
    let strength = null;
    const passingNow = out.results.filter(r => r.status === 'pass');
    if (out.load.ok && passingNow.length && run.runner && run.runner.strength) {
      const strengthTests = withoutTests(tests, out.results.filter(r => r.status !== 'pass').map(r => r.name));
      strength = await run.step('Measure test strength', async event => {
        const s = await run.runner.strength({ code, tests: strengthTests, files: state.runFiles, max: depth.mutants });
        event.detail = s.total ? `The checks caught ${s.caught} of ${s.total} planted mistakes` : 'There was no place to plant a mistake';
        if (weak(s)) event.status = 'warn';
        return s;
      });
    }

    const { failing, flaky } = summarize(out.results);
    // A check the checker was unsure about no longer needs you once the final code passes it.
    const stillUnsure = new Set(failing.map(r => r.name));
    unsure.splice(0, unsure.length, ...unsure.filter(u => stillUnsure.has(u.name)));
    const openFindings = findings.filter(f => f.verified === 'confirmed' && !f.fixed);
    const status = !out.load.ok ? 'failed' : (!out.results.length ? 'failed' : (failing.length || flaky.length || openFindings.length || unsure.length || weak(strength)) ? 'attention' : 'passed');
    const sources = testSources(tests);
    return {
      status, code, tests, depth: depth.label, rounds, removed, restored, unsure, findings, initial, strength,
      heldOut: [...heldOut].filter(n => out.results.some(r => r.name === n)),
      loadError: out.load.ok ? '' : out.load.error,
      loadStage: out.load.ok ? '' : out.load.stage,
      results: out.results.map(r => ({ ...r, kind: kindOf(r.name), label: KIND_LABEL[kindOf(r.name)], title: readable(r.name), source: sources[r.name], heldOut: heldOut.has(r.name) })),
      openQuestions: openQuestions(tests),
    };
  }

  async function writeCodeFlow(input, deps) {
    input = { ...input };
    const run = createRun(deps);
    const depth = DEPTH[input.depth] || DEPTH.standard;
    const ctx = await chooseContext(run, input);
    const plan = (label, request) => run.step(label, async event => {
      const value = normalizeSpec(await run.ask(event, Prompts.spec({ task: request.task, project: request.project, context: ctx.context }), 'json', validateSpec));
      event.detail = value.signature;
      return value;
    });
    const first0 = await plan('Plan the function', input);
    const asked = await clarify(run, deps, input, first0, next => plan('Update the plan with your answers', next));
    const spec = asked.spec;
    input = asked.input;
    const jobs = [writeTests(run, input, spec, ctx.dataNotes), writeCode(run, input, spec, ctx, false)];
    if (depth.candidates > 1) jobs.push(writeCode(run, input, spec, ctx, true));
    const [tests, first, second] = await Promise.all(jobs);
    let code = first;
    let agreement = null;
    let twin = null;
    if (second) {
      // CodeT-style choice: run both independent versions on the same tests, keep the one that passes more.
      const [a, b] = await run.step('Run both versions', async () => [
        await deps.runner.suite({ code: first, tests, files: ctx.runFiles }),
        await deps.runner.suite({ code: second, tests, files: ctx.runFiles }),
      ]);
      const pa = a.load.ok ? a.results.filter(r => r.status === 'pass').length : -1;
      const pb = b.load.ok ? b.results.filter(r => r.status === 'pass').length : -1;
      const same = a.load.ok && b.load.ok ? a.results.filter((r, i) => b.results[i] && (r.status === 'pass') === (b.results[i].status === 'pass')).length : 0;
      agreement = { first: pa, second: pb, total: Math.max(a.results.length, b.results.length), same };
      // Checks both versions fail with exactly the same result: evidence (not proof) that the test, not the code, is off.
      if (a.load.ok && b.load.ok) twin = new Set(a.results.filter(r => FAILING.has(r.status) && b.results.some(x => x.name === r.name && x.status === r.status && x.message === r.message)).map(r => r.name));
      code = pb > pa ? second : first;
      run.emit({ label: 'Compare the two versions', status: agreement.total ? 'done' : 'warn', detail: agreement.total
        ? `Version 1 passed ${Math.max(pa, 0)}, version 2 passed ${Math.max(pb, 0)}; they agreed on ${same} of ${agreement.total} checks. Kept version ${pb > pa ? 2 : 1}.`
        : 'No checks could run on either version, so they could not be compared. Kept version 1.' });
    }
    const result = await verify(run, input, { spec, code, tests, twin, runFiles: ctx.runFiles, context: ctx.context, dataNotes: ctx.dataNotes });
    return { mode: 'write', input, spec, context: ctx.chosen, agreement, ...result, usage: run.usage, events: run.events };
  }

  async function checkCodeFlow(input, deps) {
    const run = createRun(deps);
    const original = String(input.code || '').trim() + '\n';
    const shape = await run.step('Read your code', async event => {
      const info = await deps.runner.inspect(original);
      if (!info.ok) { event.status = 'warn'; event.detail = `Syntax error on line ${info.error.line}: ${info.error.message}`; }
      else event.detail = info.functions.length ? 'Found ' + info.functions.map(f => f.name).join(', ') : 'No functions found';
      return info;
    });
    const ctx = await chooseContext(run, { ...input, task: input.description || 'Check this code:\n' + original.slice(0, 2000) });
    if (shape.ok && !shape.functions.some(f => !f.signature.startsWith('class'))) {
      const result = await run.step('Run your script', async event => {
        const r = await deps.runner.script(original, ctx.runFiles);
        event.detail = r.ok ? 'Ran without an error' : 'Stopped with an error';
        if (!r.ok) event.status = 'warn';
        return r;
      });
      return { mode: 'check', input, status: result.ok ? 'attention' : 'failed', script: result, code: original, original, results: [], findings: [], removed: [], unsure: [], rounds: [], openQuestions: [],
        notice: 'Your code has no function to test, so it was only run once. Put the main calculation in a function (inputs in, result out) and check it again to get tests and a review.', usage: run.usage, events: run.events };
    }
    const describe = (label, description) => run.step(label, async event => {
      const request = Prompts.describeCode({ codeText: original, description });
      let value = normalizeSpec(await run.ask(event, request, 'json', validateSpec));
      const real = shape.ok ? shape.functions.find(f => f.name === value.function) : null;
      if (shape.ok && !real) value = { ...value, function: shape.functions[0].name, signature: shape.functions[0].signature };
      else if (real) value.signature = real.signature;
      event.detail = value.signature;
      return value;
    });
    const described = await describe('Work out what it should do', input.description);
    const task0 = (input.description || described.summary || '') + (input.description ? '' : ' (inferred from the code)');
    const asked = await clarify(run, deps, { ...input, task: task0 }, described, next => describe('Update with your answers', next.task));
    const spec = asked.spec;
    const flowInput = asked.input;
    const tests = await writeTests(run, flowInput, spec, ctx.dataNotes);
    const result = await verify(run, flowInput, { spec, code: original, tests, runFiles: ctx.runFiles, context: ctx.context, dataNotes: ctx.dataNotes });
    return { mode: 'check', input, spec, original, context: ctx.chosen, ...result, usage: run.usage, events: run.events };
  }

  /* Improve my code: rewrite for speed or clarity, with the original as the reference. Inputs are
     written by one request (which never writes expected values) and the rewrite by another (which
     never sees the inputs). Every fifth input is held out: the fixer sees only its label. */
  const MEMORY_WARN = 200e6;  // bytes at the peak of one call
  const megabytes = b => b >= 1e9 ? (b / 1e9).toFixed(1) + ' GB' : Math.max(1, Math.round(b / 1e6)) + ' MB';

  async function improveCodeFlow(input, deps) {
    const run = createRun(deps);
    const depth = DEPTH[input.depth] || DEPTH.standard;
    const tol = TOLERANCE[input.tolerance] || TOLERANCE['1e-9'];
    const original = String(input.code || '').trim() + '\n';
    const goal = String(input.goal || '').trim();
    const speedWanted = /fast|speed|slow|quick|perform|vectori|efficien|optimi/i.test(goal);
    const base = { mode: 'improve', input, original, code: original, comparison: [], rounds: [], tolerance: tol.label, speedWanted, depth: depth.label };
    const shape = await run.step('Read your code', async event => {
      const info = await deps.runner.inspect(original);
      if (!info.ok) { event.status = 'failed'; event.detail = `Syntax error on line ${info.error.line}: ${info.error.message}`; }
      else event.detail = info.functions.length ? 'Found ' + info.functions.map(f => f.name).join(', ') : 'No functions found';
      return info;
    });
    if (!shape.ok) return { ...base, status: 'failed', notice: `Your code has a syntax error on line ${shape.error.line} (${shape.error.message}), so there is no working original to compare against. Fix it first, or use Check my code.`, usage: run.usage, events: run.events };
    const funcs = shape.functions.filter(f => !f.signature.startsWith('class'));
    if (!funcs.length) return { ...base, status: 'failed', notice: 'Improve my code compares a function before and after the rewrite, and your code has no function. Put the main calculation in a function (inputs in, result out) and try again.', usage: run.usage, events: run.events };

    const ctx = await chooseContext(run, { ...input, task: goal || 'Improve this code:\n' + original.slice(0, 2000) });
    const spec = await run.step('Find the function to keep the same', async event => {
      let value = normalizeSpec(await run.ask(event, Prompts.describeCode({ codeText: original, description: '' }), 'json', validateSpec));
      const real = funcs.find(f => f.name === value.function) || funcs[0];
      value = { ...value, function: real.name, signature: real.signature, questions: [] };
      event.detail = value.signature;
      return value;
    });

    const writeCases = (extra) => run.step(extra ? 'Repair the inputs' : 'Write inputs to compare on', async event => {
      const request = Prompts.cases({ codeText: original, spec, goal, dataNotes: ctx.dataNotes });
      if (extra) request.user += '\n\nYour previous inputs did not work:\n' + extra + '\nReturn corrected code.';
      const src = LLM.extractCode(await run.ask(event, request));
      if (!/def\s+cases\s*\(/.test(src)) throw new Error('The model did not write a cases() function. Try again or use a stronger model.');
      event.detail = 'Expected results will come from your original code, not from the AI';
      return src;
    });
    const writeRewrite = () => run.step('Rewrite the code', async event => {
      const request = Prompts.improve({ codeText: original, spec, goal, context: ctx.context, project: input.project });
      let code = LLM.extractCode(await run.ask(event, request));
      const problem = Checks.formatCheck(code, spec.function, []);
      if (problem) {
        event.detail = 'Format check: ' + problem + ' Asked once more.';
        code = LLM.extractCode(await run.ask(event, { system: request.system, user: Checks.reaskPrompt(code, problem), maxTokens: request.maxTokens }));
      } else event.detail = 'Format check passed; the rewrite never saw the comparison inputs';
      return code;
    });
    let [cases, code] = await Promise.all([writeCases(), writeRewrite()]);

    const held = i => i % 5 === 4;
    let loaded = null;
    const compare = (candidate, label) => run.step(label, async event => {
      const out = await deps.runner.compare({ original, code: candidate, cases, func: spec.function, files: ctx.runFiles, rel: tol.rel, abs: tol.abs });
      loaded = candidate;
      if (!out.load.ok) {
        event.status = 'failed';
        event.detail = { original: 'Your original code could not be loaded', code: 'The rewrite could not be loaded', cases: 'The inputs could not be built' }[out.load.stage];
      } else {
        const ran = out.results.filter(r => r.status !== 'uncallable');
        const same = ran.filter(r => r.status === 'match').length;
        const skipped = out.results.length - ran.length;
        event.detail = `Same result on ${same} of ${ran.length} inputs` + (skipped ? `; ${plural(skipped, 'input')} could not call the function at all` : '');
        if (same < ran.length || skipped) event.status = 'warn';
      }
      return out;
    });
    let out = await compare(code, 'Compare with your original');
    if (!out.load.ok && out.load.stage === 'cases') {
      cases = await writeCases(out.load.error);
      out = await compare(code, 'Compare again');
    }
    // Inputs that neither version could even be called with (wrong number or kind of arguments) test
    // nothing. They are sent back once, with Python's own error, and never count as "same".
    const uncallable = r => r.load.ok ? r.results.filter(x => x.status === 'uncallable') : [];
    if (uncallable(out).length) {
      const list = uncallable(out).slice(0, 6).map(x => `- ${x.label}: ${x.detail}`).join('\n');
      cases = await writeCases(`${plural(uncallable(out).length, 'input')} could not call the function at all:\n${list}\nRemember that "args" is the list of positional arguments.`);
      out = await compare(code, 'Compare again');
    }
    if (!out.load.ok && out.load.stage !== 'code') {
      return { ...base, spec, cases, status: 'failed', loadError: out.load.error,
        notice: out.load.stage === 'original' ? 'Your original code could not be imported, so there is nothing to compare against.' : 'The comparison inputs could not be built.', usage: run.usage, events: run.events };
    }
    const initial = out.load.ok ? out.results.map(r => ({ i: r.i, status: r.status })) : [];

    const rounds = [];
    let round = 0;
    while (true) {
      const loadError = out.load.ok ? '' : out.load.error;
      const bad = out.results.filter(r => r.status !== 'match' && r.status !== 'uncallable');
      if (!loadError && !bad.length) break;
      if (round >= depth.fixRounds) break;
      round += 1;
      const visible = bad.filter(r => !held(r.i)).map(r => ({ label: r.label, args: r.args, detail: r.detail }));
      const hiddenLabels = [...new Set(bad.filter(r => held(r.i)).map(r => r.label))];
      const candidate = await run.step(`Fix round ${round} of ${depth.fixRounds}`, async event => {
        const next = LLM.extractCode(await run.ask(event, Prompts.improveFix({ codeText: code, original, goal, spec, mismatches: visible, hiddenLabels, loadError })));
        const problem = Checks.formatCheck(next, spec.function, []);
        if (problem) { event.status = 'warn'; event.detail = 'The fix failed the format check: ' + problem; return null; }
        event.detail = loadError ? 'Fixing the import error' : `Fixing ${plural(visible.length, 'input')}` + (hiddenLabels.length ? ` and ${plural(hiddenLabels.length, 'held-out input')} (shown only by label)` : '');
        return next;
      });
      if (!candidate) { rounds.push({ round, accepted: false, reason: 'format check failed' }); continue; }
      const next = await compare(candidate, `Compare after fix ${round}`);
      const matched = r => new Set(r.results.filter(x => x.status === 'match').map(x => x.i));
      const before = out.load.ok ? matched(out) : new Set();
      const after = next.load.ok ? matched(next) : new Set();
      const broke = [...before].filter(i => !after.has(i));
      if (next.load.ok && !broke.length && (after.size > before.size || !out.load.ok)) {
        rounds.push({ round, accepted: true, fixed: [...after].filter(i => !before.has(i)).length });
        code = candidate; out = next;
      } else {
        const labels = broke.map(i => out.results[i].label);
        rounds.push({ round, accepted: false, reason: broke.length ? 'it broke ' + labels.join(', ') : 'it fixed nothing', code: candidate });
        run.emit({ label: 'Kept the previous rewrite', status: 'warn', detail: 'The fix was rejected because ' + rounds.at(-1).reason + '.' });
      }
    }

    const compared = out.load.ok ? out.results.filter(r => r.status !== 'uncallable') : [];
    const notCalled = out.load.ok ? out.results.length - compared.length : 0;
    const allSame = out.load.ok && compared.length > 0 && compared.every(r => r.status === 'match');
    let speed = null;
    if (out.load.ok) {
      speed = await run.step('Measure speed', async event => {
        if (loaded !== code) await deps.runner.loadCompare({ original, code, cases, func: spec.function, files: ctx.runFiles });
        // Alternate original and new (A B A B A) so drift affects both; the spread of the three
        // original runs is the noise. Claim a difference only beyond max(1.5 x noise, 15%).
        const i = out.load.timing;
        const runs = { original: [], new: [] };
        const peak = { original: 0, new: 0 };
        for (const which of ['original', 'new', 'original', 'new', 'original']) {
          const t = await deps.runner.timing(which, i);
          if (!t) { event.status = 'warn'; event.detail = 'Timing stopped: a version took too long'; return null; }
          runs[which].push(t.per_call);
          peak[which] = Math.max(peak[which], t.peak_bytes || 0);
        }
        const median = xs => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
        const orig = median(runs.original);
        const fresh = median(runs.new);
        const noise = (Math.max(...runs.original) - Math.min(...runs.original)) / orig;
        const speedup = orig / fresh;
        const band = Math.max(1.5 * noise, 0.15);
        const verdict = speedup > 1 + band ? 'faster' : speedup < 1 / (1 + band) ? 'slower' : 'same';
        const fmt = x => x >= 10 ? x.toFixed(0) : x.toFixed(1);
        event.detail = verdict === 'faster' ? `About ${fmt(speedup)}× faster` : verdict === 'slower' ? `About ${fmt(1 / speedup)}× slower` : 'No clear difference in speed';
        // A vectorized rewrite can be faster by holding far more in memory (real run: an n x n distance
        // matrix, 1 GB at 5000 points). Browsers give Pyodide a few GB at most, so say so.
        const memoryHeavy = peak.new > MEMORY_WARN && peak.new > 2 * peak.original;
        if (memoryHeavy) { event.detail += `, but it needs about ${megabytes(peak.new)} of memory (the original ${megabytes(peak.original)})`; event.status = 'warn'; }
        return { original: orig, originalRuns: runs.original, newRuns: runs.new, new: fresh, speedup, noise, band, verdict, input: out.load.labels[i], peakOriginal: peak.original, peakNew: peak.new, memoryHeavy };
      });
    }
    let strength = null;
    if (allSame) {
      strength = await run.step('Measure test strength', async event => {
        const s = await deps.runner.compareStrength({ original, code, cases, func: spec.function, files: ctx.runFiles, rel: tol.rel, abs: tol.abs, max: depth.mutants });
        event.detail = s.total ? `The inputs caught ${s.caught} of ${s.total} planted mistakes in the rewrite` : 'There was no place to plant a mistake';
        if (weak(s)) event.status = 'warn';
        return s;
      });
    }
    const notSpeedy = speedWanted && speed && speed.verdict !== 'faster';
    const status = !out.load.ok || !compared.length ? 'failed' : (!allSame || notCalled || notSpeedy || weak(strength) || (speed && speed.memoryHeavy)) ? 'attention' : 'passed';
    const notes = [...new Set(out.results.map(r => r.note).filter(Boolean))];
    return { ...base, spec, cases, code, status, speed, strength, notes, rounds, initial, notCalled,
      loadError: out.load.ok ? '' : out.load.error,
      comparison: out.results.map(r => ({ ...r, held: held(r.i) })),
      context: ctx.chosen, usage: run.usage, events: run.events };
  }

  const api = { DEPTH, TOLERANCE, chooseHeldOut, improveCode: improveCodeFlow, KIND_LABEL, blocks, testSources, withoutTests, openQuestions, readable, kindOf, normalizeSpec, validateSpec, writeCode: writeCodeFlow, checkCode: checkCodeFlow };
  if (isNode) module.exports = api;
  else globalThis.CompassPipeline = api;
})();
