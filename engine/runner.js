/* Runs Python code and tests (see harness.py). RunnerCore holds the logic shared by the browser
   (PyRunner, a Web Worker with time limits) and the Node tests (same harness, real Pyodide):
   each test or comparison runs separately, so one that hangs is stopped and reported. */
(() => {
  'use strict';
  class TimeoutError extends Error {}

  class RunnerCore {
    /* Subclasses provide: start(), call(op, payload, ms), and recover() after a timeout. */
    async inspect(code) { await this.start(); return this.call('inspect', { code }, 20000); }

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
          await this.recover();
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

    /* Test strength: plant one small mistake at a time and see whether the checks notice.
       check(mutantCode, ms) must resolve to {status: 'caught'|'survived', by, reason}. */
    async plant(code, max, check, perMutantMs) {
      await this.start();
      const mutants = await this.call('mutants', { code, max }, 30000);
      const results = [];
      for (const m of mutants) {
        let outcome;
        try { outcome = await check(m.code, perMutantMs); }
        catch (error) {
          if (!(error instanceof TimeoutError)) throw error;
          outcome = { status: 'caught', by: null, reason: 'the changed code ran too long' };
          await this.recover();
        }
        results.push({ line: m.line, description: m.description, ...outcome });
      }
      return {
        total: results.length,
        caught: results.filter(r => r.status === 'caught').length,
        survived: results.filter(r => r.status === 'survived').map(r => ({ line: r.line, description: r.description })),
        results,
      };
    }

    async strength({ code, tests, files = {}, max = 10, perMutantMs = 6000 }) {
      return this.plant(code, max, async (mutant, ms) => {
        const load = await this.call('load', { code: mutant, tests, files }, 60000);
        if (!load.ok) return { status: 'caught', by: null, reason: 'the changed code did not load' };
        return this.call('runall', { limit: ms / 1000 * 0.75 }, ms);
      }, perMutantMs);
    }

    /* Compare a rewrite with the original on every input; each input runs separately. */
    async compare({ original, code, cases, func, files = {}, rel = 1e-9, abs = 0, perCaseMs = 15000, onCase }) {
      await this.start();
      const payload = { original, code, cases, func, files };
      const load = await this.call('compare_load', payload, 240000);
      if (!load.ok) return { load, results: [] };
      const results = [];
      for (let i = 0; i < load.count; i++) {
        let result;
        try { result = await this.call('compare_one', { i, rel, abs }, perCaseMs); }
        catch (error) {
          if (!(error instanceof TimeoutError)) throw error;
          result = { i, label: load.labels[i], status: 'timeout', detail: error.message + ' (one of the versions took too long on this input)', note: '', max_rel: 0 };
          await this.recover();
          await this.call('compare_load', payload, 240000);
        }
        results.push(result);
        if (onCase) onCase(result);
      }
      return { load, results };
    }

    async compareStrength({ original, code, cases, func, files = {}, rel = 1e-9, abs = 0, max = 10, perMutantMs = 8000 }) {
      return this.plant(code, max, async (mutant, ms) => {
        const load = await this.call('compare_load', { original, code: mutant, cases, func, files }, 60000);
        if (!load.ok) return { status: 'caught', by: null, reason: 'the changed code did not load' };
        return this.call('compare_all', { rel, abs, limit: ms / 1000 * 0.75 }, ms);
      }, perMutantMs);
    }

    /* Project map: imports, calls and data-file mentions, parsed by Python itself (no model). */
    async projectGraph(files, data) {
      await this.start();
      return this.call('project_graph', { files, data }, 60000);
    }

    async loadCompare({ original, code, cases, func, files = {} }) {
      await this.start();
      return this.call('compare_load', { original, code, cases, func, files }, 240000);
    }

    /* Seconds per call on one input (needs a compare() or loadCompare() first). */
    async timing(which, i) {
      try { return await this.call('time', { which, i }, 30000); }
      catch (error) { if (error instanceof TimeoutError) { await this.recover(); return null; } throw error; }
    }
  }

  class PyRunner extends RunnerCore {
    constructor({ workerUrl = 'engine/runner-worker.js?v=c3a31c0e9e', index, onProgress } = {}) {
      super();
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
    async recover() { await this.start(); }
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
        this.worker.postMessage({ id, op, payload });
      });
    }
  }

  const api = { RunnerCore, PyRunner, TimeoutError };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else globalThis.CompassRunner = api;
})();
