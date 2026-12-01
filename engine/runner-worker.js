/* Module worker: runs Python (Pyodide, compiled to WebAssembly) off the page's main thread.
   The page ends this worker when a test runs too long, so a hung test cannot freeze the tab. */
const params = new URL(self.location.href).searchParams;
const INDEX = params.get('index') || 'https://cdn.jsdelivr.net/pyodide/v314.0.8/full/';
let py;
let ready;

async function init() {
  const { loadPyodide } = await import(INDEX + 'pyodide.mjs');
  py = await loadPyodide({ indexURL: INDEX });
  const harness = await fetch(new URL('harness.py' + new URL(import.meta.url).search, import.meta.url)).then(r => {
    if (!r.ok) throw new Error('Could not load the test harness (HTTP ' + r.status + ').');
    return r.text();
  });
  py.runPython(harness);
}

async function packages(source) {
  try {
    await py.loadPackagesFromImports(source, { messageCallback: message => self.postMessage({ progress: message }) });
  } catch (error) {
    self.postMessage({ progress: 'Some packages could not be loaded: ' + (error.message || error) });
  }
}

const call = (name, ...args) => JSON.parse(py.globals.get(name)(...args));

self.onmessage = async ({ data }) => {
  const { id, op } = data;
  try {
    ready ||= init();
    await ready;
    let result;
    if (op === 'init') result = { version: py.version };
    else if (op === 'inspect') result = call('rc_inspect', data.code);
    else if (op === 'load') {
      await packages(data.code + '\n' + data.tests);
      result = call('rc_load', data.code, data.tests, JSON.stringify(data.files || {}));
    } else if (op === 'run') result = call('rc_run_one', data.name);
    else if (op === 'script') {
      await packages(data.code);
      result = call('rc_run_script', data.code);
    } else throw new Error('Unknown operation ' + op);
    self.postMessage({ id, ok: true, result });
  } catch (error) {
    self.postMessage({ id, ok: false, error: String((error && error.message) || error) });
  }
};
