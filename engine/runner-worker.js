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

const NEEDS_PACKAGES = new Set(['load', 'script', 'compare_load']);

self.onmessage = async ({ data }) => {
  const { id, op, payload = {} } = data;
  try {
    ready ||= init();
    await ready;
    let result;
    if (op === 'init') result = { version: py.version };
    else {
      if (NEEDS_PACKAGES.has(op)) {
        // Project modules the code imports may themselves import numpy, scipy or pandas: scan them too.
        const projectCode = Object.entries(payload.files || {}).filter(([path]) => /\.py$/i.test(path)).map(([, text]) => text);
        // "import pytest" in AI tests is served by the harness's small shim, so pytest itself is not downloaded.
        const source = [payload.original, payload.code, payload.tests, payload.cases, ...projectCode].filter(Boolean).join('\n');
        await packages(source.replace(/^\s*(import\s+pytest|from\s+pytest\s+import\b).*$/gm, ''));
      }
      result = JSON.parse(py.globals.get('rc_dispatch')(op, JSON.stringify(payload)));
    }
    self.postMessage({ id, ok: true, result });
  } catch (error) {
    self.postMessage({ id, ok: false, error: String((error && error.message) || error) });
  }
};
