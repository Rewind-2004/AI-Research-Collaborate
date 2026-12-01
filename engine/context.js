/* Builds a compact map of a research project (like a repository map in coding tools): file names,
   sizes, the functions each Python file defines, and the columns of each data file. The model reads
   the map, picks the few files a task needs, and only those are read in full. Data files are never
   sent whole: only their first lines. Everything stays in the browser. */
(() => {
  'use strict';
  const SKIP_DIRS = /(^|\/)(\.git|node_modules|__pycache__|\.venv|venv|env|\.ipynb_checkpoints|dist|build|\.mypy_cache|\.pytest_cache|\.idea|\.vscode)(\/|$)/;
  const TEXT = /\.(py|ipynb|csv|tsv|txt|md|json|yaml|yml|toml|cfg|ini|r|jl|m|sh|dat)$/i;
  const DATA = /\.(csv|tsv|dat|txt)$/i;
  const MAX_READ = 2 * 1024 * 1024;

  function wanted(path, size) {
    if (SKIP_DIRS.test(path) || /(^|\/)\./.test(path.replace(/^\.\//, ''))) return 'skip';
    if (!TEXT.test(path)) return 'binary';
    return size > MAX_READ && !DATA.test(path) ? 'large' : 'text';
  }

  function pySignatures(text) {
    const out = [];
    const re = /^( {0,4})(?:async\s+)?(def|class)\s+(\w+)\s*(\(([\s\S]*?)\))?\s*(->\s*[^:\n]+)?:/gm;
    let m;
    while ((m = re.exec(text)) && out.length < 40) {
      if (m[3].startsWith('_') && m[3] !== '__init__') continue;
      const args = (m[5] || '').replace(/\s+/g, ' ').trim();
      out.push((m[1] ? '  ' : '') + (m[2] === 'class' ? 'class ' + m[3] : `def ${m[3]}(${args})${m[6] ? ' ' + m[6].trim() : ''}`));
    }
    return out;
  }

  function summarize(path, text) {
    if (/\.py$/i.test(path)) {
      const sigs = pySignatures(text);
      const doc = (text.match(/^\s*(?:"""|''')([\s\S]*?)(?:"""|''')/) || [])[1];
      return [doc ? doc.trim().split('\n')[0].slice(0, 120) : '', ...sigs].filter(Boolean).join('\n');
    }
    if (/\.ipynb$/i.test(path)) {
      try {
        const nb = JSON.parse(text);
        const src = (nb.cells || []).filter(c => c.cell_type === 'code').map(c => [].concat(c.source).join('')).join('\n');
        return ['notebook, ' + (nb.cells || []).length + ' cells', ...pySignatures(src)].join('\n');
      } catch { return 'notebook (could not parse)'; }
    }
    if (DATA.test(path)) {
      const lines = text.split(/\r?\n/).filter(l => l.trim()).slice(0, 3);
      const rows = text.split(/\r?\n/).filter(l => l.trim()).length;
      return lines.join('\n') + (rows > 3 ? `\n... (${rows} lines)` : '');
    }
    if (/\.json$/i.test(path)) {
      try { const v = JSON.parse(text); return Array.isArray(v) ? `array of ${v.length}` : 'keys: ' + Object.keys(v).slice(0, 15).join(', '); }
      catch { return 'JSON (could not parse)'; }
    }
    return (text.split(/\r?\n/).find(l => l.trim()) || '').slice(0, 120);
  }

  /* files: [{path, size, text|null}] -> entries with a summary for the map */
  function buildMap(files) {
    return files.slice(0, 3000).map(f => {
      const status = wanted(f.path, f.size);
      if (status === 'skip') return null;
      const text = typeof f.text === 'string' ? f.text : null;
      return { path: f.path, size: f.size, status, summary: text !== null ? summarize(f.path, text) : '' };
    }).filter(Boolean);
  }

  const human = n => n < 1024 ? n + ' B' : n < 1048576 ? (n / 1024).toFixed(1) + ' KB' : (n / 1048576).toFixed(1) + ' MB';

  /* Files a file uses, from the project graph (imports, resolved calls, data files it names). */
  function uses(graph, path) {
    if (!graph || !graph.edges) return [];
    return [...new Set(graph.edges.filter(e => e.from === path).map(e => e.to))];
  }

  function mapText(entries, budget = 12000, graph = null) {
    let out = '';
    for (const e of entries) {
      const head = `${e.path} (${human(e.size)}${e.status === 'binary' ? ', not text' : ''})`;
      const used = uses(graph, e.path);
      const summary = [e.summary, used.length ? 'uses: ' + used.join(', ') : ''].filter(Boolean).join('\n');
      const body = summary ? '\n' + summary.split('\n').map(l => '    ' + l).join('\n') : '';
      if (out.length + head.length + body.length > budget) { out += `\n... ${entries.length} files in total; the rest are not shown`; break; }
      out += (out ? '\n' : '') + head + body;
    }
    return out;
  }

  /* The text the code writer sees: Python files in full (trimmed), data files as their first lines. */
  function gather(files, paths, budget = 24000) {
    const byPath = new Map(files.map(f => [f.path, f]));
    const out = [];
    let used = 0;
    for (const path of paths) {
      const f = byPath.get(path);
      if (!f || typeof f.text !== 'string') continue;
      const data = DATA.test(path);
      let text = data ? f.text.split(/\r?\n/).slice(0, 6).join('\n') : f.text;
      let note = data ? 'first lines only' : '';
      const room = Math.max(0, Math.min(8000, budget - used));
      if (text.length > room) { text = text.slice(0, room); note = (note ? note + '; ' : '') + 'trimmed'; }
      if (!text) break;
      used += text.length;
      out.push({ path, text, note });
    }
    return out;
  }

  /* Files written into the in-browser Python so code can import project modules and read chosen data. */
  function runFiles(files, paths, limit = 8 * 1024 * 1024) {
    const out = {};
    let used = 0;
    const chosen = new Set(paths);
    const order = files.filter(f => typeof f.text === 'string' && !f.partial && (/\.py$/i.test(f.path) || chosen.has(f.path)))
      .sort((a, b) => Number(chosen.has(b.path)) - Number(chosen.has(a.path)));
    for (const f of order) {
      if (used + f.text.length > limit) continue;
      out[f.path] = f.text;
      used += f.text.length;
    }
    return out;
  }

  /* Add what the chosen files depend on: imports and calls seen in the code, and data files they
     name (only their first lines are sent). Returns the additions with the reason for each. */
  function withDependencies(paths, graph, max = 8) {
    if (!graph || !graph.edges) return [];
    const chosen = new Set(paths);
    const added = [];
    for (const e of graph.edges) {
      if (chosen.size >= max) break;
      if (!chosen.has(e.from) || chosen.has(e.to)) continue;
      if (e.provenance !== 'seen' && e.kind !== 'reads') continue;
      chosen.add(e.to);
      added.push({ path: e.to, why: `${e.kind === 'reads' ? 'named in' : e.kind === 'calls' ? 'called from' : 'imported by'} ${e.from}` });
    }
    return added;
  }

  /* Files that use any of these files (seen in code): what a change to them could affect. */
  function usedBy(graph, paths) {
    if (!graph || !graph.edges) return [];
    const set = new Set(paths);
    return [...new Set(graph.edges.filter(e => set.has(e.to) && !set.has(e.from) && e.provenance === 'seen').map(e => e.from))];
  }

  function dataNotes(files, paths) {
    const byPath = new Map(files.map(f => [f.path, f]));
    return paths.filter(p => DATA.test(p) && byPath.get(p)?.text)
      .map(p => `${p}:\n` + byPath.get(p).text.split(/\r?\n/).slice(0, 4).join('\n')).join('\n\n');
  }

  const api = { buildMap, mapText, uses, withDependencies, usedBy, gather, runFiles, dataNotes, summarize, pySignatures, wanted, human };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else globalThis.CompassContext = api;
})();
