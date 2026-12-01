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

/* Pyodide finds imports by parsing the source, and a syntax error anywhere makes it find none. One
   broken AI-written test could then keep numpy from loading for correct code. So the import lines
   are collected from each source separately and handed over as a small file that always parses.
   "import pytest" is left out: the harness serves a small shim instead of downloading pytest. */
function importLines(sources) {
  const names = new Set();
  for (const text of sources.filter(Boolean)) {
    for (const m of String(text).matchAll(/^[ \t]*from[ \t]+([A-Za-z_]\w*)[\w.]*[ \t]+import\b/gm)) names.add(m[1]);
    for (const m of String(text).matchAll(/^[ \t]*import[ \t]+([A-Za-z_][\w.]*(?:[ \t]+as[ \t]+\w+)?(?:[ \t]*,[ \t]*[A-Za-z_][\w.]*(?:[ \t]+as[ \t]+\w+)?)*)/gm)) {
      for (const part of m[1].split(',')) names.add(part.trim().split(/[.\s]/)[0]);
    }
  }
  names.delete('pytest');
  return [...names].map(n => 'import ' + n).join('\n');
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
        await packages(importLines([payload.original, payload.code, payload.tests, payload.cases, ...projectCode]));
      }
      result = JSON.parse(py.globals.get('rc_dispatch')(op, JSON.stringify(payload)));
    }
    self.postMessage({ id, ok: true, result });
  } catch (error) {
    self.postMessage({ id, ok: false, error: String((error && error.message) || error) });
  }
};
