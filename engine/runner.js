/* Runs Python code and tests in a Web Worker (see runner-worker.js and harness.py).
   Each test runs separately with a time limit; a test that hangs is stopped and reported. */
(() => {
  'use strict';
  class TimeoutError extends Error {}

  class PyRunner {
    constructor({ workerUrl = 'engine/runner-worker.js?v=430a67d1b9', index, onProgress } = {}) {
      this.workerUrl = workerUrl;
      this.index = index || globalThis.COMPASS_PYODIDE_INDEX;
      this.onProgress = onProgress || (() => {});
      this.worker = null;
      this.pending = new Map();
      this.seq = 0;
      this.version = null;
    }
    start() {
      if (this.worker) return this.ready;
      const url = new URL(this.workerUrl, globalThis.location.href);
      if (this.index) url.searchParams.set('index', this.index);
      this.worker = new Worker(url, { type: 'module' });
      this.worker.onmessage = ({ data }) => {
        if (data.progress) { this.onProgress(data.progress); return; }
        const job = this.pending.get(data.id);
        if (!job) return;
        this.pending.delete(data.id);
        clearTimeout(job.timer);
        data.ok ? job.resolve(data.result) : job.reject(new Error(data.error));
      };
      this.worker.onerror = event => {
        const message = event.message || 'Python could not start in this browser.';
        for (const job of this.pending.values()) { clearTimeout(job.timer); job.reject(new Error(message)); }
        this.pending.clear();
        this.stop();
      };
      this.ready = this.call('init', {}, 180000).then(result => { this.version = result.version; return result; });
      this.ready.catch(() => this.stop());
      return this.ready;
    }
    stop() {
      if (this.worker) this.worker.terminate();
      this.worker = null;
      this.ready = null;
    }
    call(op, payload, ms) {
      if (!this.worker) this.start();
      const id = ++this.seq;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          this.pending.delete(id);
          this.stop();
          reject(new TimeoutError('Stopped after ' + Math.round(ms / 1000) + ' s'));
        }, ms);
        this.pending.set(id, { resolve, reject, timer });
        this.worker.postMessage({ id, op, ...payload });
      });
    }
    async inspect(code) {
      await this.start();
      return this.call('inspect', { code }, 20000);
    }
    async script(code, files = {}) {
      await this.start();
      try { return await this.call('script', { code, files }, 60000); }
      catch (error) { if (error instanceof TimeoutError) return { ok: false, error: error.message }; throw error; }
    }
    /* Load the code and tests, run every test, and re-run failures once to spot flaky tests. */
    async suite({ code, tests, files = {}, perTestMs = 10000, onTest } = {}) {
      await this.start();
      const load = await this.call('load', { code, tests, files }, 240000);
      if (!load.ok) return { load, results: [] };
      const results = [];
      for (const test of load.tests) {
        let result;
        try { result = await this.call('run', { name: test.name }, perTestMs); }
        catch (error) {
          if (!(error instanceof TimeoutError)) throw error;
          result = { name: test.name, kind: test.kind, status: 'timeout', message: error.message + ' (took too long; possible infinite loop or very slow code)' };
          await this.start();
          await this.call('load', { code, tests, files }, 240000);
        }
        if (result.status === 'fail' || result.status === 'error') {
          let again;
          try { again = await this.call('run', { name: test.name }, perTestMs); } catch { again = null; }
          if (again && again.status === 'pass') result = { ...result, status: 'flaky', message: 'Passed on one run and failed on another: ' + result.message };
        }
        results.push(result);
        if (onTest) onTest(result);
      }
      return { load, results };
    }
  }

  const api = { PyRunner, TimeoutError };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else globalThis.CompassRunner = api;
})();
