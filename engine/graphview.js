/* Two small SVG views, drawn without any library:
   - the project map: files as nodes, imports/calls/data mentions as edges (from harness.py's
     parser), grouped by folder, with the files used for the last task highlighted;
   - the literature map: papers found by year and citations, with citation links among them.
   Layout is a deterministic force simulation (the same project always gives the same picture).
   Colors: one highlight (#e85d04, 3:1 on white) against neutral gray; type is shown by shape and
   identity by labels, so nothing depends on color alone. */
(() => {
  'use strict';
  const HIGHLIGHT = '#e85d04';
  const DATA = /\.(csv|tsv|dat|txt)$/i;

  function hash(text) {
    let h = 2166136261;
    for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
    return (h >>> 0) / 4294967296;
  }

  /* Fruchterman-Reingold with a pull toward each group's centre. Returns [{x, y}] per node. */
  function forceLayout(nodes, edges, { width = 900, height = 560, iterations = 280, labelRoom = 0 } = {}) {
    const n = nodes.length;
    if (!n) return [];
    const groups = [...new Set(nodes.map(d => d.group))];
    const ring = Math.min(width, height) * (groups.length > 1 ? 0.3 : 0);
    const centre = groups.map((g, i) => ({ x: width / 2 + ring * Math.cos(2 * Math.PI * i / groups.length), y: height / 2 + ring * Math.sin(2 * Math.PI * i / groups.length) }));
    const gi = nodes.map(d => groups.indexOf(d.group));
    const pos = nodes.map((d, i) => ({ x: centre[gi[i]].x + (hash(d.id) - 0.5) * 90, y: centre[gi[i]].y + (hash(d.id + '#') - 0.5) * 90 }));
    const index = new Map(nodes.map((d, i) => [d.id, i]));
    const links = edges.map(e => [index.get(e.from), index.get(e.to)]).filter(([a, b]) => a !== undefined && b !== undefined && a !== b);
    const k = Math.sqrt((width * height) / n) * 0.5;
    const pad = 28;
    for (let it = 0; it < iterations; it++) {
      const temp = (width * 0.07) * (1 - it / iterations) + 0.4;
      const dx = new Float64Array(n), dy = new Float64Array(n);
      for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
        let x = pos[i].x - pos[j].x, y = pos[i].y - pos[j].y;
        if (x === 0 && y === 0) { x = 0.01 * (i - j); y = 0.01; }
        const d2 = x * x + y * y, d = Math.sqrt(d2), f = (k * k) / d;
        const same = gi[i] === gi[j] ? 0.8 : 2.2;
        dx[i] += (x / d) * f * same; dy[i] += (y / d) * f * same;
        dx[j] -= (x / d) * f * same; dy[j] -= (y / d) * f * same;
      }
      for (const [a, b] of links) {
        const x = pos[a].x - pos[b].x, y = pos[a].y - pos[b].y;
        const d = Math.sqrt(x * x + y * y) + 0.01, f = (d * d) / k;
        dx[a] -= (x / d) * f; dy[a] -= (y / d) * f;
        dx[b] += (x / d) * f; dy[b] += (y / d) * f;
      }
      const sum = groups.map(() => ({ x: 0, y: 0, c: 0 }));
      for (let i = 0; i < n; i++) { sum[gi[i]].x += pos[i].x; sum[gi[i]].y += pos[i].y; sum[gi[i]].c++; }
      for (let i = 0; i < n; i++) {
        const s = sum[gi[i]];
        dx[i] += (s.x / s.c - pos[i].x) * 2.2 + (width / 2 - pos[i].x) * 0.05;
        dy[i] += (s.y / s.c - pos[i].y) * 2.2 + (height / 2 - pos[i].y) * 0.05;
        const len = Math.sqrt(dx[i] * dx[i] + dy[i] * dy[i]) || 1;
        pos[i].x = Math.min(width - pad - labelRoom, Math.max(pad, pos[i].x + (dx[i] / len) * Math.min(len, temp)));
        pos[i].y = Math.min(height - pad, Math.max(pad, pos[i].y + (dy[i] / len) * Math.min(len, temp)));
      }
    }
    return pos;
  }

  /* Push folder boxes apart until they no longer overlap, moving each folder as a whole so the
     layout inside it is kept. box(d, p) gives a node's extent including its label. */
  function separateGroups(nodes, pos, { width = 900, height = 560, margin = 14, box, iterations = 60 } = {}) {
    const out = pos.map(p => ({ ...p }));
    const groups = [...new Set(nodes.map(d => d.group))];
    if (groups.length < 2) return out;
    const members = groups.map(g => nodes.map((d, i) => (d.group === g ? i : -1)).filter(i => i >= 0));
    const extent = idx => {
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (const i of idx) { const b = box(nodes[i], out[i]); x0 = Math.min(x0, b.x0); y0 = Math.min(y0, b.y0); x1 = Math.max(x1, b.x1); y1 = Math.max(y1, b.y1); }
      return { x0: x0 - margin, y0: y0 - margin, x1: x1 + margin, y1: y1 + margin };
    };
    const shift = (idx, dx, dy) => { for (const i of idx) { out[i].x += dx; out[i].y += dy; } };
    for (let it = 0; it < iterations; it++) {
      let moved = false;
      const boxes = members.map(extent);
      for (let a = 0; a < groups.length; a++) for (let b = a + 1; b < groups.length; b++) {
        const A = boxes[a], B = boxes[b];
        const ox = Math.min(A.x1, B.x1) - Math.max(A.x0, B.x0), oy = Math.min(A.y1, B.y1) - Math.max(A.y0, B.y0);
        if (ox <= 0 || oy <= 0) continue;
        moved = true;
        const ca = { x: (A.x0 + A.x1) / 2, y: (A.y0 + A.y1) / 2 }, cb = { x: (B.x0 + B.x1) / 2, y: (B.y0 + B.y1) / 2 };
        if (ox < oy) { const d = (ox / 2 + 1) * (ca.x <= cb.x ? 1 : -1); shift(members[a], -d, 0); shift(members[b], d, 0); }
        else { const d = (oy / 2 + 1) * (ca.y <= cb.y ? 1 : -1); shift(members[a], 0, -d); shift(members[b], 0, d); }
      }
      // Keep every folder inside the frame.
      members.forEach(idx => {
        const e = extent(idx);
        const dx = e.x0 < 0 ? -e.x0 : e.x1 > width ? width - e.x1 : 0;
        const dy = e.y0 < 0 ? -e.y0 : e.y1 > height ? height - e.y1 : 0;
        if (dx || dy) shift(idx, dx, dy);
      });
      if (!moved) break;
    }
    return out;
  }

  /* Which files become nodes: code, notebooks, data, and anything an edge points at. Large
     projects are shown by folder. */
  function projectNodes(entries, graph, limit = 220) {
    const edges = (graph && graph.edges) || [];
    const linked = new Set(edges.flatMap(e => [e.from, e.to]));
    const files = (graph && graph.files) || {};
    const keep = entries.filter(e => {
      const code = /\.(py|ipynb)$/i.test(e.path);
      if (/(^|\/)__init__\.py$/.test(e.path) && !linked.has(e.path) && !(files[e.path] && files[e.path].defs.length)) return false;
      return code || DATA.test(e.path) || linked.has(e.path);
    });
    const folder = p => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '(top level)');
    if (keep.length <= limit) {
      return {
        mode: 'files',
        nodes: keep.map(e => ({ id: e.path, label: e.path.split('/').pop(), group: folder(e.path), kind: /\.ipynb$/i.test(e.path) ? 'notebook' : DATA.test(e.path) ? 'data' : /\.py$/i.test(e.path) ? 'code' : 'other', size: e.size, defs: (files[e.path] && files[e.path].defs) || [], error: files[e.path] && files[e.path].error })),
        edges: edges.filter(e => keep.some(k => k.path === e.from) && keep.some(k => k.path === e.to)),
      };
    }
    const top = p => (p.includes('/') ? p.split('/')[0] : '(top level)');
    const counts = new Map();
    for (const e of keep) counts.set(top(e.path), (counts.get(top(e.path)) || 0) + 1);
    const agg = new Map();
    for (const e of edges) {
      const a = top(e.from), b = top(e.to);
      if (a === b) continue;
      const key = a + '\u0000' + b + '\u0000' + e.provenance;
      if (!agg.has(key)) agg.set(key, { from: a, to: b, kind: 'uses', provenance: e.provenance, details: [] });
      if (agg.get(key).details.length < 6) agg.get(key).details.push(`${e.from} → ${e.to}`);
    }
    return { mode: 'folders', nodes: [...counts].map(([id, c]) => ({ id, label: `${id} (${c} files)`, group: id, kind: 'folder', count: c, defs: [] })), edges: [...agg.values()] };
  }

  /* ---------------- DOM helpers (browser only) ---------------- */
  const NS = 'http://www.w3.org/2000/svg';
  function svg(tag, attrs = {}, ...children) {
    const node = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) if (v !== undefined && v !== null && v !== false) node.setAttribute(k, v);
    for (const c of children) if (c) node.append(c);
    return node;
  }
  function html(tag, attrs = {}, ...children) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v === undefined || v === null || v === false) continue;
      if (k === 'text') node.textContent = v;
      else if (k === 'class') node.className = v;
      else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
      else node.setAttribute(k, v === true ? '' : v);
    }
    for (const c of children.flat()) if (c !== null && c !== undefined && c !== false) node.append(c);
    return node;
  }
  function tooltip(stage) {
    const tip = html('div', { class: 'viz-tip', role: 'status', hidden: true });
    stage.append(tip);
    return {
      show(lines, x, y) {
        tip.replaceChildren(...lines.map((l, i) => html(i ? 'span' : 'strong', { text: l })));
        tip.hidden = false;
        const box = stage.getBoundingClientRect();
        tip.style.left = Math.min(box.width - 260, Math.max(4, x - box.left + 14)) + 'px';
        tip.style.top = Math.max(4, y - box.top + 14) + 'px';
      },
      hide() { tip.hidden = true; },
    };
  }
  function shape(kind, r) {
    if (kind === 'data') return svg('rect', { x: -r, y: -r, width: 2 * r, height: 2 * r, rx: 2 });
    if (kind === 'folder') return svg('rect', { x: -r * 1.3, y: -r, width: 2.6 * r, height: 2 * r, rx: 5 });
    return svg('circle', { r });
  }

  /* ---------------- project map ---------------- */
  function renderProjectMap(container, { entries, graph, used = [], affected = [] }) {
    container.replaceChildren();
    const view = projectNodes(entries, graph);
    if (!view.nodes.length) { container.append(html('p', { class: 'note', text: 'No code or data files to map yet.' })); return; }
    const W = 900, H = 560;
    const extentOf = (d, p) => ({ x0: p.x - 12, y0: p.y - 32, x1: p.x + 14 + 7 * Math.min(d.label.length, 22), y1: p.y + 12 });
    const raw = forceLayout(view.nodes, view.edges, { width: W, height: H, labelRoom: 90 });
    const pos = view.mode === 'files' ? separateGroups(view.nodes, raw, { width: W, height: H, box: extentOf }) : raw;
    const byId = new Map(view.nodes.map((d, i) => [d.id, { ...d, ...pos[i], i }]));
    const usedSet = new Set(used), affectedSet = new Set(affected);
    const showLabels = view.nodes.length <= 40;
    const degree = new Map();
    for (const e of view.edges) { degree.set(e.from, (degree.get(e.from) || 0) + 1); degree.set(e.to, (degree.get(e.to) || 0) + 1); }
    const hubs = new Set([...degree].sort((a, b) => b[1] - a[1]).slice(0, 10).map(x => x[0]));

    let guessed = true;
    let selected = null;
    let box = { x: 0, y: 0, w: W, h: H };

    const search = html('input', { type: 'search', placeholder: 'Find a file', 'aria-label': 'Find a file on the map', class: 'map-search' });
    const toggle = html('label', { class: 'inline-check' }, html('input', { type: 'checkbox', checked: true }), ' Show links guessed from names');
    const zoomIn = html('button', { type: 'button', class: 'small', text: '+', 'aria-label': 'Zoom in' });
    const zoomOut = html('button', { type: 'button', class: 'small', text: '−', 'aria-label': 'Zoom out' });
    const fit = html('button', { type: 'button', class: 'small', text: 'Fit' });
    const bar = html('div', { class: 'map-bar' }, search, toggle, html('div', { class: 'map-zoom' }, zoomIn, zoomOut, fit));

    const root = svg('svg', { viewBox: `0 0 ${W} ${H}`, class: 'map-svg', role: 'group', 'aria-label': `Project map with ${view.nodes.length} ${view.mode === 'folders' ? 'folders' : 'files'}` });
    root.append(svg('defs', {}, svg('marker', { id: 'map-arrow', viewBox: '0 0 10 10', refX: 9, refY: 5, markerWidth: 6, markerHeight: 6, orient: 'auto-start-reverse' }, svg('path', { d: 'M0 1 L9 5 L0 9 Z', fill: '#8f8f8f' }))));
    const groupLayer = svg('g', { class: 'map-groups' });
    const edgeLayer = svg('g', { class: 'map-edges' });
    const nodeLayer = svg('g', { class: 'map-nodes' });
    root.append(groupLayer, edgeLayer, nodeLayer);

    // A light box per folder, labelled at its top-left corner.
    if (view.mode === 'files') {
      const groups = new Map();
      for (const d of byId.values()) {
        const g = groups.get(d.group) || { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
        const e = extentOf(d, d);
        g.x0 = Math.min(g.x0, e.x0); g.y0 = Math.min(g.y0, e.y0); g.x1 = Math.max(g.x1, e.x1); g.y1 = Math.max(g.y1, e.y1);
        groups.set(d.group, g);
      }
      if (groups.size > 1) for (const [name, g] of groups) {
        const x = g.x0 - 4, y = g.y0 - 4, w = g.x1 - g.x0 + 8, h = g.y1 - g.y0 + 10;
        groupLayer.append(svg('rect', { x, y, width: w, height: h, rx: 10, class: 'map-folder' }),
          svg('text', { x: x + 10, y: y + 16, class: 'map-group' }, document.createTextNode(name === '(top level)' ? 'top level' : name + '/')));
      }
    }

    const edgeEls = view.edges.map(e => {
      const a = byId.get(e.from), b = byId.get(e.to);
      const dx = b.x - a.x, dy = b.y - a.y, d = Math.hypot(dx, dy) || 1;
      const end = { x: b.x - (dx / d) * 11, y: b.y - (dy / d) * 11 };
      const line = svg('line', { x1: a.x, y1: a.y, x2: end.x, y2: end.y, class: 'map-edge ' + e.provenance, 'marker-end': 'url(#map-arrow)' });
      edgeLayer.append(line);
      return { e, line };
    });

    const stage = html('div', { class: 'map-stage' }, root);
    const tip = tooltip(stage);
    const detail = html('div', { class: 'map-detail', 'aria-live': 'polite' }, html('p', { class: 'note', text: 'Click a file to see what it uses and what uses it.' }));

    const nodeEls = [...byId.values()].map(d => {
      const r = d.kind === 'folder' ? 9 + Math.min(12, Math.sqrt(d.count)) : 8;
      const cls = ['map-node', d.kind, usedSet.has(d.id) ? 'used' : '', affectedSet.has(d.id) ? 'affected' : '', d.error ? 'broken' : ''].filter(Boolean).join(' ');
      const g = svg('g', { class: cls, transform: `translate(${d.x},${d.y})`, tabindex: 0, role: 'button', 'aria-label': `${d.id}${usedSet.has(d.id) ? ', used for your last task' : ''}` });
      g.append(svg('circle', { r: 16, class: 'hit' }), shape(d.kind, r));
      if (d.kind === 'notebook') g.append(svg('circle', { r: r - 3.5, class: 'inner' }));
      const label = svg('text', { x: r + 5, y: 4, class: 'map-label' }, document.createTextNode(d.label));
      label.style.display = showLabels || usedSet.has(d.id) || hubs.has(d.id) ? '' : 'none';
      g.append(label);
      const lines = () => [d.id, d.kind === 'folder' ? `${d.count} files` : `${d.kind}${d.defs.length ? `, defines ${d.defs.length}` : ''}`, `${view.edges.filter(e => e.from === d.id).length} out, ${view.edges.filter(e => e.to === d.id).length} in`];
      g.addEventListener('pointerenter', ev => tip.show(lines(), ev.clientX, ev.clientY));
      g.addEventListener('pointerleave', () => tip.hide());
      g.addEventListener('focus', () => { const b = g.getBoundingClientRect(); tip.show(lines(), b.right, b.bottom); });
      g.addEventListener('blur', () => tip.hide());
      g.addEventListener('click', () => select(d.id));
      g.addEventListener('keydown', ev => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); select(d.id); } });
      nodeLayer.append(g);
      return { d, g, label };
    });

    function paint() {
      const near = new Set();
      if (selected) {
        near.add(selected);
        for (const { e } of edgeEls) if (e.from === selected || e.to === selected) { near.add(e.from); near.add(e.to); }
      }
      const query = search.value.trim().toLowerCase();
      for (const { e, line } of edgeEls) {
        const hide = !guessed && e.provenance === 'guessed';
        line.style.display = hide ? 'none' : '';
        line.classList.toggle('faded', Boolean(selected) && e.from !== selected && e.to !== selected);
      }
      for (const { d, g, label } of nodeEls) {
        const match = query && d.id.toLowerCase().includes(query);
        g.classList.toggle('faded', (Boolean(selected) && !near.has(d.id)) || (Boolean(query) && !match));
        g.classList.toggle('selected', d.id === selected);
        g.classList.toggle('match', Boolean(match));
        label.style.display = showLabels || usedSet.has(d.id) || hubs.has(d.id) || near.has(d.id) || match ? '' : 'none';
      }
    }
    function linkList(list, key) {
      if (!list.length) return html('p', { class: 'note', text: 'Nothing.' });
      return html('ul', { class: 'map-links' }, ...list.map(e => html('li', {},
        html('button', { type: 'button', class: 'linklike', text: e[key], onclick: () => select(e[key]) }),
        html('span', { class: 'note', text: ` ${e.kind}${e.provenance === 'guessed' ? ' (guessed from names)' : ''}${e.details.length ? ': ' + e.details.join('; ') : ''}` }))));
    }
    function select(id) {
      selected = selected === id ? null : id;
      paint();
      if (!selected) { detail.replaceChildren(html('p', { class: 'note', text: 'Click a file to see what it uses and what uses it.' })); return; }
      const d = byId.get(id);
      detail.replaceChildren(...[
        html('h4', { text: d.id }),
        usedSet.has(id) ? html('p', { class: 'flag', text: 'Read for your last task.' }) : affectedSet.has(id) ? html('p', { class: 'flag', text: 'Uses a file read for your last task: a change there could affect it.' }) : null,
        d.error ? html('p', { class: 'note', text: 'Python could not parse this file (' + d.error + '), so its links are missing.' }) : null,
        d.defs.length ? html('p', {}, html('strong', { text: 'Defines: ' }), d.defs.slice(0, 14).join(', ') + (d.defs.length > 14 ? ', …' : '')) : null,
        html('p', {}, html('strong', { text: 'Uses' })), linkList(view.edges.filter(e => e.from === id), 'to'),
        html('p', {}, html('strong', { text: 'Used by' })), linkList(view.edges.filter(e => e.to === id), 'from')].filter(Boolean));
    }

    // Pan and zoom by changing the viewBox.
    const setBox = () => root.setAttribute('viewBox', `${box.x} ${box.y} ${box.w} ${box.h}`);
    const zoom = (factor, cx = box.x + box.w / 2, cy = box.y + box.h / 2) => {
      const w = Math.min(W * 2, Math.max(W / 8, box.w * factor)), h = w * H / W;
      box = { x: cx - (cx - box.x) * (w / box.w), y: cy - (cy - box.y) * (h / box.h), w, h };
      setBox();
    };
    root.addEventListener('wheel', ev => {
      ev.preventDefault();
      const r = root.getBoundingClientRect();
      zoom(ev.deltaY > 0 ? 1.15 : 1 / 1.15, box.x + (ev.clientX - r.left) / r.width * box.w, box.y + (ev.clientY - r.top) / r.height * box.h);
    }, { passive: false });
    let drag = null;
    root.addEventListener('pointerdown', ev => { if (ev.target === root || (ev.target.closest && ev.target.closest('.map-groups'))) { drag = { x: ev.clientX, y: ev.clientY, box: { ...box } }; root.setPointerCapture(ev.pointerId); } });
    root.addEventListener('pointermove', ev => {
      if (!drag) return;
      const r = root.getBoundingClientRect();
      box = { ...drag.box, x: drag.box.x - (ev.clientX - drag.x) / r.width * box.w, y: drag.box.y - (ev.clientY - drag.y) / r.height * box.h };
      setBox();
    });
    root.addEventListener('pointerup', () => { drag = null; });
    zoomIn.addEventListener('click', () => zoom(1 / 1.3));
    zoomOut.addEventListener('click', () => zoom(1.3));
    fit.addEventListener('click', () => { box = { x: 0, y: 0, w: W, h: H }; setBox(); });
    search.addEventListener('input', paint);
    toggle.querySelector('input').addEventListener('change', ev => { guessed = ev.target.checked; paint(); });

    const legend = html('div', { class: 'map-legend' },
      html('span', {}, svgIcon('code'), ' code file'), html('span', {}, svgIcon('notebook'), ' notebook'), html('span', {}, svgIcon('data'), ' data file'),
      html('span', {}, svgLine(false), ' seen in the code'), html('span', {}, svgLine(true), ' guessed from names'),
      used.length ? html('span', {}, svgIcon('code', 'used'), ' read for your last task') : null,
      affected.length ? html('span', {}, svgIcon('code', 'affected'), ' uses those files') : null);
    const note = view.mode === 'folders' ? html('p', { class: 'note', text: `This project has many files, so the map shows top-level folders. Each link means files in one folder use files in another.` }) : null;
    container.append(...[bar, stage, legend, note, detail].filter(Boolean));
    paint();
    return { select };
  }
  function svgIcon(kind, extra = '') {
    const s = svg('svg', { viewBox: '-10 -10 20 20', width: 16, height: 16, class: 'map-node legend-icon ' + kind + ' ' + extra, 'aria-hidden': 'true' }, shape(kind, 7));
    if (kind === 'notebook') s.append(svg('circle', { r: 3.5, class: 'inner' }));
    return s;
  }
  function svgLine(dashed) {
    return svg('svg', { viewBox: '0 0 26 10', width: 26, height: 10, 'aria-hidden': 'true' }, svg('line', { x1: 1, y1: 5, x2: 25, y2: 5, class: 'map-edge ' + (dashed ? 'guessed' : 'seen') }));
  }

  /* ---------------- literature map ---------------- */
  function literatureScales(works, now = new Date().getFullYear()) {
    const years = works.map(w => w.year).filter(Boolean);
    let lo = years.length ? Math.min(...years) : now - 10;
    let hi = Math.max(now, years.length ? Math.max(...years) : now);
    if (hi - lo < 4) lo = hi - 4;
    const maxCited = Math.max(1, ...works.map(w => w.cited || 0));
    const top = Math.pow(10, Math.ceil(Math.log10(maxCited + 1)));
    return { lo, hi: hi + 1, top, x: (year, left, right) => left + ((year - lo) / (hi + 1 - lo)) * (right - left), y: (cited, bottom, upper) => bottom - (Math.log10((cited || 0) + 1) / Math.log10(top + 1)) * (bottom - upper) };
  }

  function renderLiteratureMap(container, { works, links = [], closest = [], reading = [], onPick }) {
    container.replaceChildren();
    const placed = works.filter(w => w.year);
    if (placed.length < 2) return;
    const W = 680, H = 330, L = 56, R = W - 18, T = 16, B = H - 38;
    const s = literatureScales(placed);
    const closeSet = new Set(closest), readSet = new Set(reading);
    const root = svg('svg', { viewBox: `0 0 ${W} ${H}`, class: 'lit-svg', role: 'img', 'aria-label': `Papers found, by year and citations; ${links.length} citation links among them` });
    const grid = svg('g', { class: 'lit-grid' });
    for (let v = 1; v <= s.top; v *= 10) {
      const y = s.y(v, B, T);
      grid.append(svg('line', { x1: L, x2: R, y1: y, y2: y }), svg('text', { x: L - 8, y: y + 4, 'text-anchor': 'end' }, document.createTextNode(v >= 1000 ? v / 1000 + 'k' : String(v))));
    }
    grid.append(svg('text', { x: L - 8, y: B + 4, 'text-anchor': 'end' }, document.createTextNode('0')));
    const step = Math.max(1, Math.ceil((s.hi - s.lo) / 8));
    for (let yr = Math.ceil(s.lo / step) * step; yr <= s.hi - 1; yr += step) grid.append(svg('text', { x: s.x(yr, L, R), y: B + 20, 'text-anchor': 'middle' }, document.createTextNode(String(yr))));
    grid.append(svg('line', { x1: L, x2: R, y1: B, y2: B, class: 'axis' }));
    grid.append(svg('text', { x: 12, y: T + (B - T) / 2, transform: `rotate(-90 12 ${T + (B - T) / 2})`, 'text-anchor': 'middle', class: 'axis-title' }, document.createTextNode('times cited (log)')));
    root.append(grid);
    const at = new Map(placed.map(w => [w.id, { x: s.x(w.year + 0.5, L, R), y: s.y(w.cited, B, T) }]));
    const linkLayer = svg('g', { class: 'lit-links' });
    for (const l of links) {
      const a = at.get(l.from), b = at.get(l.to);
      if (!a || !b) continue;
      const mx = (a.x + b.x) / 2, my = Math.min(a.y, b.y) - 18;
      linkLayer.append(svg('path', { d: `M${a.x},${a.y} Q${mx},${my} ${b.x},${b.y}` }));
    }
    root.append(linkLayer);
    // Your idea sits at "now"; dashed lines show its closest papers.
    const ideaX = s.x(s.hi - 0.5, L, R), ideaY = B - 10;
    const ideaLayer = svg('g', { class: 'lit-idea' });
    for (const id of closest) { const p = at.get(id); if (p) ideaLayer.append(svg('line', { x1: ideaX, y1: ideaY, x2: p.x, y2: p.y })); }
    ideaLayer.append(svg('path', { d: `M${ideaX} ${ideaY - 7} L${ideaX + 7} ${ideaY} L${ideaX} ${ideaY + 7} L${ideaX - 7} ${ideaY} Z`, class: 'idea-mark' }),
      svg('text', { x: ideaX - 10, y: ideaY - 10, 'text-anchor': 'end', class: 'lit-label' }, document.createTextNode('your idea')));
    root.append(ideaLayer);
    const stage = html('div', { class: 'lit-stage' }, root);
    const tip = tooltip(stage);
    const dots = svg('g', { class: 'lit-dots' });
    for (const w of placed) {
      const p = at.get(w.id);
      const kind = closeSet.has(w.id) ? 'closest' : readSet.has(w.id) ? 'reading' : 'other';
      const g = svg('g', { class: 'lit-dot ' + kind, transform: `translate(${p.x},${p.y})`, tabindex: 0, role: 'button', 'aria-label': `${w.id}: ${w.title}, ${w.year}, cited ${w.cited ?? 0} times` });
      g.append(svg('circle', { r: 12, class: 'hit' }), svg('circle', { r: kind === 'closest' ? 6 : 5 }));
      if (kind !== 'other') g.append(svg('text', { x: 8, y: -7, class: 'lit-label' }, document.createTextNode(w.id)));
      const lines = [w.title, `${w.year}, cited ${w.cited ?? 0} times`, kind === 'closest' ? 'closest to your idea' : kind === 'reading' ? 'suggested reading' : ''].filter(Boolean);
      g.addEventListener('pointerenter', ev => tip.show(lines, ev.clientX, ev.clientY));
      g.addEventListener('pointerleave', () => tip.hide());
      g.addEventListener('focus', () => { const b = g.getBoundingClientRect(); tip.show(lines, b.right, b.bottom); });
      g.addEventListener('blur', () => tip.hide());
      g.addEventListener('click', () => onPick && onPick(w.id));
      g.addEventListener('keydown', ev => { if ((ev.key === 'Enter' || ev.key === ' ') && onPick) { ev.preventDefault(); onPick(w.id); } });
      dots.append(g);
    }
    root.append(dots);
    const recent = placed.filter(w => w.year >= new Date().getFullYear() - 3).length;
    container.append(stage, html('div', { class: 'map-legend' },
      html('span', {}, dotIcon('closest'), ' closest to your idea'), html('span', {}, dotIcon('reading'), ' suggested reading'), html('span', {}, dotIcon('other'), ' other papers found'),
      html('span', {}, lineIcon(), ' one cites the other')),
      html('p', { class: 'note', text: `${placed.length} papers placed by year and citations. ${recent} ${recent === 1 ? 'is' : 'are'} from the last three years; ${links.length} citation ${links.length === 1 ? 'link joins' : 'links join'} papers in this set. Citations favour older papers, so a recent paper low on the chart can still matter.` }));
  }
  function dotIcon(kind) { return svg('svg', { viewBox: '-8 -8 16 16', width: 14, height: 14, class: 'lit-dot ' + kind, 'aria-hidden': 'true' }, svg('circle', { r: 5 })); }
  function lineIcon() { return svg('svg', { viewBox: '0 0 26 10', width: 26, height: 10, class: 'lit-links', 'aria-hidden': 'true' }, svg('path', { d: 'M1 8 Q13 0 25 8' })); }

  const api = { HIGHLIGHT, hash, forceLayout, separateGroups, projectNodes, literatureScales, renderProjectMap, renderLiteratureMap };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else globalThis.CompassGraph = api;
})();
