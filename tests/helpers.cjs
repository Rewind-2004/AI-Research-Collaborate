/* Shared by the engine tests and tools/make-examples.cjs: a Node version of the browser's Python
   runner (same harness, real Pyodide) and a scripted model that records every prompt it gets. */
const fs = require('node:fs');
const path = require('node:path');
const LLM = require('../engine/llm.js');

const { RunnerCore } = require('../engine/runner.js');
let pyodidePromise;

/* The browser's runner logic (RunnerCore) on top of Pyodide in Node. No time limits here: the
   harness's own deadline still stops planted mistakes that loop. */
class NodeRunner extends RunnerCore {
  async start() {
    pyodidePromise ||= (async () => {
      const { loadPyodide } = await import('pyodide');
      const py = await loadPyodide();
      py.runPython(fs.readFileSync(path.join(__dirname, '..', 'engine', 'harness.py'), 'utf8'));
      return py;
    })();
    return pyodidePromise;
  }
  async recover() {}
  async call(op, payload) {
    const py = await this.start();
    return JSON.parse(py.globals.get('rc_dispatch')(op, JSON.stringify(payload)));
  }
}
const nodeRunner = () => new NodeRunner();

/* A scripted model: picks a reply by which step's system prompt it receives, and records prompts. */
function scriptedModel(replies) {
  const seen = [];
  const pick = (system, user) => {
    const step = /choose which files/.test(system) ? 'select'
      : /precise Python function interface/.test(system) ? 'spec'
      : /describe what a scientist wants/.test(system) ? 'describe'
      : /write tests for a Python function you cannot see/.test(system) ? 'tests'
      : /check whether failing tests expect/.test(system) ? 'judge'
      : /gives exactly the same results as the original/.test(system) ? 'improvefix'
      : /choose test inputs for comparing two versions/.test(system) ? 'cases'
      : /rewrite Python for a scientist without changing/.test(system) ? 'improve'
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
