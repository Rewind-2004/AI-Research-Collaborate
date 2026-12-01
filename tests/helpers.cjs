/* Shared by the engine tests and tools/make-examples.cjs: a Node version of the browser's Python
   runner (same harness, real Pyodide) and a scripted model that records every prompt it gets. */
const fs = require('node:fs');
const path = require('node:path');
const LLM = require('../engine/llm.js');

let pyodidePromise;
function nodeRunner() {
  pyodidePromise ||= (async () => {
    const { loadPyodide } = await import('pyodide');
    const py = await loadPyodide();
    py.runPython(fs.readFileSync(path.join(__dirname, '..', 'engine', 'harness.py'), 'utf8'));
    return py;
  })();
  const call = async (name, ...args) => JSON.parse((await pyodidePromise).globals.get(name)(...args));
  return {
    async inspect(code) { return call('rc_inspect', code); },
    async script(code) { return call('rc_run_script', code); },
    async suite({ code, tests, files = {} }) {
      const load = await call('rc_load', code, tests, JSON.stringify(files));
      if (!load.ok) return { load, results: [] };
      const results = [];
      for (const t of load.tests) results.push(await call('rc_run_one', t.name));
      return { load, results };
    },
  };
}

/* A scripted model: picks a reply by which step's system prompt it receives, and records prompts. */
function scriptedModel(replies) {
  const seen = [];
  const pick = (system, user) => {
    const step = /choose which files/.test(system) ? 'select'
      : /precise Python function interface/.test(system) ? 'spec'
      : /describe what a scientist wants/.test(system) ? 'describe'
      : /write tests for a Python function you cannot see/.test(system) ? 'tests'
      : /check whether failing tests expect/.test(system) ? 'judge'
      : /fix Python code/.test(system) ? 'fix'
      : /review scientific Python/.test(system) ? 'review'
      : /write correct, readable Python/.test(system) ? 'code'
      : /check a research idea/.test(system) ? 'queries'
      : /assess a research idea/.test(system) ? 'report' : 'unknown';
    seen.push({ step, system, user });
    const queue = replies[step];
    if (!queue || !queue.length) throw new Error('no scripted reply for ' + step);
    const reply = queue.length > 1 ? queue.shift() : queue[0];
    return typeof reply === 'function' ? reply(user) : reply;
  };
  const usage = { input: 10, output: 5 };
  return {
    seen,
    async chat(config, request) { return { text: pick(request.system, request.user), usage, ms: 1 }; },
    async chatJson(config, request, options, validate = () => true) {
      const text = pick(request.system, request.user);
      const value = LLM.extractJson(text);
      const verdict = validate(value);
      if (verdict !== true) throw new Error('invalid: ' + verdict);
      return { value, text, usage, repaired: false };
    },
  };
}

const fence = code => '```python\n' + code + '\n```';

module.exports = { nodeRunner, scriptedModel, fence };
