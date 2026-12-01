/* Project map, dependency-aware context, literature links and the idea evaluation fields. */
const test = require('node:test');
const assert = require('node:assert/strict');
const Context = require('../engine/context.js');
const Graph = require('../engine/graphview.js');
const Ideas = require('../engine/ideas.js');
const Pipeline = require('../engine/pipeline.js');
const { nodeRunner, scriptedModel, fence } = require('./helpers.cjs');

const PROJECT = {
  'analysis/fit.py': 'import numpy as np\n\ndef fit_decay(df):\n    return 1, 2\n\ndef helper():\n    pass\n',
  'analysis/__init__.py': '',
  'run.py': 'from analysis.fit import fit_decay\nimport analysis.fit as F\nimport pandas as pd\n\ndf = pd.read_csv("data/counts.csv")\nprint(fit_decay(df), F.helper())\nplot_it()\n',
  'plots.py': 'def plot_it():\n    pass\n',
  'notebook.ipynb': JSON.stringify({ cells: [{ cell_type: 'code', source: ['%matplotlib inline\n', 'from plots import plot_it\n', 'plot_it()\n', 'open("raw/Counts.CSV")'] }] }),
  'broken.py': 'def f(:\n',
};
const DATA = ['data/counts.csv', 'raw/counts.csv'];
const edgeKey = e => `${e.from}>${e.to}:${e.kind}:${e.provenance}`;

test('project graph: imports and resolved calls are "seen", name-only matches are "guessed"', async () => {
  const g = await nodeRunner().projectGraph(PROJECT, DATA);
  const keys = g.edges.map(edgeKey).sort();
  assert.deepEqual(keys, [
    'notebook.ipynb>plots.py:calls:seen', 'notebook.ipynb>plots.py:imports:seen', 'notebook.ipynb>raw/counts.csv:reads:guessed',
    'run.py>analysis/fit.py:calls:seen', 'run.py>analysis/fit.py:imports:seen', 'run.py>data/counts.csv:reads:guessed', 'run.py>plots.py:calls:guessed',
  ]);
  assert.deepEqual(g.files['analysis/fit.py'].defs, ['fit_decay', 'helper']);
  assert.match(g.files['broken.py'].error, /line 1/);
  assert.ok(g.edges.find(e => e.kind === 'calls' && e.from === 'run.py' && e.provenance === 'seen').details.includes('F.helper()'));
});

test('context: the map lists what each file uses; chosen files bring their seen dependencies', async () => {
  const g = await nodeRunner().projectGraph(PROJECT, DATA);
  // (numpy is not available to Pyodide in Node, so the module the code imports avoids it here)
  const runnable = { ...PROJECT, 'analysis/fit.py': PROJECT['analysis/fit.py'].replace('import numpy as np\n', '') };
  const files = Object.entries(runnable).map(([path, text]) => ({ path, size: text.length, text })).concat(DATA.map(path => ({ path, size: 20, text: 't,counts\n0,100\n' })));
  const map = Context.mapText(Context.buildMap(files), 12000, g);
  assert.match(map, /run\.py[^\n]*\n(?:.*\n)*?\s+uses: analysis\/fit\.py, plots\.py, data\/counts\.csv/);
  const extra = Context.withDependencies(['run.py'], g);
  assert.deepEqual(extra.map(e => e.path), ['analysis/fit.py', 'data/counts.csv']);
  assert.match(extra[0].why, /imported by run\.py/);
  assert.deepEqual(Context.usedBy(g, ['analysis/fit.py']), ['run.py']);

  const model = scriptedModel({
    select: [JSON.stringify({ files: [{ path: 'run.py', why: 'the analysis script' }] })],
    spec: [JSON.stringify({ function: 'half_life', signature: 'def half_life(df)', summary: 'Half-life.', inputs: [], returns: 's', assumptions: [], questions: [] })],
    code: [fence('from analysis.fit import fit_decay\nimport math\n\ndef half_life(df):\n    A, tau = fit_decay(df)\n    return tau * math.log(2)')],
    tests: [fence('def test_hand_half_life():\n    check_close(half_life(None), 2 * 0.6931471805599453)')],
    review: [JSON.stringify({ findings: [] })],
  });
  const result = await Pipeline.writeCode({ task: 'Half-life from the decay fit.', depth: 'standard', files, graph: g }, { config: {}, llm: model, runner: nodeRunner() });
  assert.deepEqual(result.context.map(f => [f.path, f.by]), [['run.py', 'model'], ['analysis/fit.py', 'map'], ['data/counts.csv', 'map']]);
  assert.match(model.seen.find(s => s.step === 'code').user, /--- analysis\/fit\.py ---\n\ndef fit_decay/);
  assert.match(model.seen.find(s => s.step === 'select').user, /uses: analysis\/fit\.py/);
  assert.equal(result.status, 'passed');
});

test('layout: deterministic, inside the frame, groups stay together', () => {
  const nodes = ['a/x.py', 'a/y.py', 'a/z.py', 'b/p.py', 'b/q.py', 'c.csv'].map(id => ({ id, group: id.includes('/') ? id.split('/')[0] : 'top' }));
  const edges = [{ from: 'a/x.py', to: 'a/y.py' }, { from: 'b/p.py', to: 'a/x.py' }, { from: 'b/q.py', to: 'c.csv' }];
  const one = Graph.forceLayout(nodes, edges, { width: 900, height: 560 });
  const two = Graph.forceLayout(nodes, edges, { width: 900, height: 560 });
  assert.deepEqual(one, two);
  for (const p of one) assert.ok(Number.isFinite(p.x) && p.x >= 28 && p.x <= 872 && p.y >= 28 && p.y <= 532);
  const dist = (i, j) => Math.hypot(one[i].x - one[j].x, one[i].y - one[j].y);
  const within = (dist(0, 1) + dist(0, 2) + dist(1, 2)) / 3;
  const across = (dist(0, 3) + dist(1, 4) + dist(2, 3)) / 3;
  assert.ok(within < across, `within ${within} should be < across ${across}`);
});

test('project nodes: big projects collapse to folders; empty __init__ files are skipped', () => {
  const entries = Array.from({ length: 300 }, (_, i) => ({ path: `pkg${i % 3}/m${i}.py`, size: 10 })).concat([{ path: 'pkg0/__init__.py', size: 0 }]);
  const view = Graph.projectNodes(entries, { files: {}, edges: [{ from: 'pkg0/m0.py', to: 'pkg1/m1.py', provenance: 'seen' }] });
  assert.equal(view.mode, 'folders');
  assert.deepEqual(view.nodes.map(n => n.id).sort(), ['pkg0', 'pkg1', 'pkg2']);
  assert.equal(view.edges.length, 1);
  const small = Graph.projectNodes([{ path: 'a.py', size: 1 }, { path: 'pkg/__init__.py', size: 0 }, { path: 'notes.md', size: 5 }], { files: {}, edges: [] });
  assert.deepEqual(small.nodes.map(n => n.id), ['a.py']);
});

test('literature: citation links come from reference lists; scales are monotonic', () => {
  const works = [
    { id: 'W1', oaId: 'W100', refs: ['W200', 'W999'], year: 2021, cited: 10 },
    { id: 'W2', oaId: 'W200', refs: [], year: 2010, cited: 900 },
    { id: 'W3', oaId: null, refs: ['W100'], year: 2024, cited: 0 },
  ];
  assert.deepEqual(Ideas.citationLinks(works), [{ from: 'W1', to: 'W2' }, { from: 'W3', to: 'W1' }]);
  const s = Graph.literatureScales(works, 2026);
  assert.ok(s.x(2010, 0, 100) < s.x(2024, 0, 100));
  assert.ok(s.y(900, 300, 0) < s.y(10, 300, 0) && s.y(10, 300, 0) < s.y(0, 300, 0));
  assert.equal(s.top, 1000);
});

test('idea evaluation: contribution types, skills and comparison rows are checked against the search', async () => {
  const page = { meta: { count: 50 }, results: [
    { id: 'https://openalex.org/W100', display_name: 'Paper A', publication_year: 2020, cited_by_count: 5, doi: null, abstract_inverted_index: null, authorships: [], referenced_works: ['https://openalex.org/W200'] },
    { id: 'https://openalex.org/W200', display_name: 'Paper B', publication_year: 2012, cited_by_count: 80, doi: null, abstract_inverted_index: null, authorships: [], referenced_works: [] },
  ] };
  const model = scriptedModel({
    queries: [JSON.stringify({ restated: 'x', field: 'y', queries: ['q one'], open_problem: null })],
    report: [JSON.stringify({ novelty: 'partly explored', prior_knowledge: 'some', feasibility: 'ambitious but workable', summary: 's', warning: null,
      contribution: { types: ['Faster', 'cheaper', 'louder'], explain: 'Uses fewer measurements.' },
      skills: [{ skill: 'Python', status: 'have', why: 'stated' }, { skill: 'Bayesian fitting', status: 'maybe', why: '' }],
      comparison: [{ id: 'W1', method: 'least squares', data: 'simulated', finding: 'works', limitation: 'not in abstract' }, { id: 'W7', method: 'invented' }],
      your_idea: { method: 'Bayesian', data: 'lab counts', finding: 'tighter bounds', limitation: 'priors' },
      closest: [{ id: 'W1', relation: 'same' }], gaps: [], reading: [], first_steps: [], ask_yourself: [], coverage: '' })],
  });
  const result = await Ideas.explore({ idea: 'Fewer counts for half-lives', background: 'physics student' }, { config: {}, llm: model, fetchImpl: async () => ({ ok: true, json: async () => page }) });
  assert.deepEqual(result.report.contribution.types, ['faster', 'cheaper']);
  assert.deepEqual(result.report.skills.map(k => k.status), ['have', 'unclear']);
  assert.deepEqual(result.report.comparison.map(r => r.id), ['W1']);
  assert.equal(result.report.dropped, 1);
  assert.deepEqual(result.links, [{ from: 'W1', to: 'W2' }]);
  assert.match(model.seen.find(s => s.step === 'report').user, /higher \(better accuracy or quality\)/);
});
