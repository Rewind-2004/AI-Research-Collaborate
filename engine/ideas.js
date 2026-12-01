/* "Explore an idea": search the literature, then judge novelty, prior knowledge and feasibility
   using only the papers found. Paper links always come from the search results, never from the
   model, and any reference the model makes to a paper that was not found is removed. */
(() => {
  'use strict';
  const isNode = typeof module !== 'undefined' && module.exports;
  const Prompts = isNode ? require('./prompts.js') : globalThis.CompassPrompts;
  const LLM = isNode ? require('./llm.js') : globalThis.CompassLLM;

  function abstractFromIndex(index) {
    if (!index || typeof index !== 'object') return '';
    const words = [];
    for (const [word, positions] of Object.entries(index)) for (const p of positions) words[p] = word;
    return words.filter(Boolean).join(' ');
  }
  const shortId = url => (typeof url === 'string' ? (url.match(/W\d+$/) || [null])[0] : null);
  const clip = (text, n) => (text && text.length > n ? text.slice(0, n).replace(/\s+\S*$/, '') + '…' : text || '');
  const stripTags = text => String(text || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

  async function openAlex(query, { key, fetchImpl, signal }) {
    const url = new URL('https://api.openalex.org/works');
    url.searchParams.set('search', query);
    url.searchParams.set('per_page', '8');
    url.searchParams.set('select', 'id,display_name,publication_year,cited_by_count,doi,abstract_inverted_index,primary_location,authorships,referenced_works');
    if (key) url.searchParams.set('api_key', key);
    const r = await fetchImpl(url.href, { signal, credentials: 'omit', referrerPolicy: 'no-referrer' });
    if (!r.ok) throw new Error('OpenAlex returned HTTP ' + r.status + (r.status === 429 ? ' (daily free budget used up; add a free OpenAlex key in the API tab)' : ''));
    const data = await r.json();
    return {
      count: data.meta?.count ?? null, source: 'OpenAlex',
      works: (data.results || []).map(w => ({
        title: w.display_name, year: w.publication_year, cited: w.cited_by_count,
        oaId: shortId(w.id), refs: (w.referenced_works || []).map(shortId).filter(Boolean),
        url: w.doi || w.id, doi: w.doi ? w.doi.replace(/^https?:\/\/doi.org\//, '') : '',
        venue: w.primary_location?.source?.display_name || '',
        authors: (w.authorships || []).slice(0, 3).map(a => a.author?.display_name).filter(Boolean),
        abstract: clip(abstractFromIndex(w.abstract_inverted_index), 600),
      })),
    };
  }

  async function crossref(query, { fetchImpl, signal }) {
    const url = new URL('https://api.crossref.org/works');
    url.searchParams.set('query', query);
    url.searchParams.set('rows', '8');
    url.searchParams.set('select', 'DOI,title,issued,is-referenced-by-count,abstract,author,container-title');
    const r = await fetchImpl(url.href, { signal, credentials: 'omit', referrerPolicy: 'no-referrer' });
    if (!r.ok) throw new Error('Crossref returned HTTP ' + r.status);
    const data = await r.json();
    return {
      count: data.message?.['total-results'] ?? null, source: 'Crossref',
      works: (data.message?.items || []).map(w => ({
        title: (w.title || [''])[0], year: w.issued?.['date-parts']?.[0]?.[0] || null, cited: w['is-referenced-by-count'],
        url: 'https://doi.org/' + w.DOI, doi: w.DOI, venue: (w['container-title'] || [''])[0],
        authors: (w.author || []).slice(0, 3).map(a => [a.given, a.family].filter(Boolean).join(' ')),
        abstract: clip(stripTags(w.abstract), 600),
      })),
    };
  }

  async function search(query, options) {
    try { return await openAlex(query, options); }
    catch (error) {
      if (options.signal && options.signal.aborted) throw error;
      const fallback = await crossref(query, options);
      fallback.note = error.message + '; used Crossref instead.';
      return fallback;
    }
  }

  const NOVELTY = ['already done', 'partly explored', 'little prior work found'];
  const PRIOR = ['strong', 'some', 'thin'];
  const FEASIBLE = ['good starting project', 'ambitious but workable', 'high risk', 'likely intractable for now'];
  const CONTRIBUTION = ['higher', 'faster', 'stronger', 'cheaper', 'broader'];
  const SKILL = ['have', 'learn', 'unclear'];

  /* Citation links among the papers found: A -> B when A's reference list contains B. */
  function citationLinks(works) {
    const byOa = new Map(works.filter(w => w.oaId).map(w => [w.oaId, w.id]));
    const links = [];
    for (const w of works) for (const ref of w.refs || []) if (byOa.has(ref) && byOa.get(ref) !== w.id) links.push({ from: w.id, to: byOa.get(ref) });
    return links;
  }

  function validateReport(v) {
    if (!v || typeof v !== 'object') return 'a JSON object';
    for (const [key, allowed] of [['novelty', NOVELTY], ['prior_knowledge', PRIOR], ['feasibility', FEASIBLE]]) {
      if (!allowed.includes(v[key])) return `"${key}" as one of ${allowed.join(' | ')}`;
    }
    return typeof v.summary === 'string' ? true : 'a "summary"';
  }

  async function explore(input, deps) {
    const { config, signal, onEvent = () => {} } = deps;
    const llm = deps.llm || LLM;
    const fetchImpl = deps.fetchImpl || globalThis.fetch.bind(globalThis);
    const usage = { calls: 0, input: 0, output: 0 };
    const events = [];
    let seq = 0;
    const tally = u => { usage.calls++; usage.input += u.input || 0; usage.output += u.output || 0; };
    async function step(label, fn) {
      const event = { id: ++seq, label, status: 'running', started: Date.now() };
      events.push(event); onEvent(event, events);
      try {
        const out = await fn(event);
        Object.assign(event, { status: event.status === 'running' ? 'done' : event.status, ms: Date.now() - event.started });
        onEvent(event, events);
        return out;
      } catch (error) {
        Object.assign(event, { status: 'failed', detail: error.message, ms: Date.now() - event.started });
        onEvent(event, events);
        throw error;
      }
    }
    async function askJson(event, request, validate) {
      const record = { prompt: request.system + '\n\n---\n\n' + request.user };
      event.calls = (event.calls || []).concat(record);
      const r = await llm.chatJson(config, request, { signal }, validate);
      tally(r.usage); record.reply = r.text;
      return r.value;
    }

    const plan = await step('Turn the idea into search queries', async event => {
      const value = await askJson(event, Prompts.ideaQueries({ idea: input.idea, background: input.background }),
        v => Array.isArray(v && v.queries) && v.queries.filter(q => typeof q === 'string' && q.trim()).length ? true : 'a "queries" list');
      value.queries = value.queries.filter(q => typeof q === 'string' && q.trim()).slice(0, 4);
      event.detail = value.queries.map(q => '“' + q + '”').join(', ');
      return value;
    });

    const searches = await step('Search the literature', async event => {
      const results = [];
      for (const query of plan.queries) {
        if (signal && signal.aborted) throw new DOMException('Stopped', 'AbortError');
        try { results.push({ query, ...(await search(query, { key: input.openAlexKey, fetchImpl, signal })) }); }
        catch (error) { results.push({ query, count: null, works: [], error: error.message }); }
      }
      const total = results.reduce((n, r) => n + r.works.length, 0);
      if (!total) throw new Error('No papers could be retrieved (' + (results.find(r => r.error)?.error || 'no results') + ').');
      event.detail = results.map(r => `“${r.query}”: ${r.count ?? '?'} matches`).join('; ');
      return results;
    });

    // Merge, de-duplicate, number W1..Wn.
    const seen = new Set();
    const works = [];
    for (const r of searches) for (const w of r.works) {
      const key = (w.doi || w.title || '').toLowerCase();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      works.push({ ...w, id: 'W' + (works.length + 1), query: r.query });
      if (works.length >= 20) break;
    }
    const year = new Date().getFullYear();
    const signals = {
      counts: searches.map(r => ({ query: r.query, count: r.count, source: r.source, note: r.note || r.error || '' })),
      recent: works.filter(w => w.year && w.year >= year - 3).length,
      total: works.length,
      topCited: [...works].sort((a, b) => (b.cited || 0) - (a.cited || 0)).slice(0, 3),
    };

    const report = await step('Judge novelty, prior knowledge and feasibility', async event => {
      const value = await askJson(event, Prompts.ideaReport({ idea: input.idea, background: input.background, restated: plan.restated, works, counts: signals.counts, openProblem: plan.open_problem }), validateReport);
      // Keep only references to papers that were actually found.
      const ids = new Set(works.map(w => w.id));
      let dropped = 0;
      for (const key of ['closest', 'reading']) {
        const list = Array.isArray(value[key]) ? value[key] : [];
        value[key] = list.filter(item => { const ok = item && ids.has(item.id); if (!ok) dropped++; return ok; });
      }
      for (const key of ['gaps', 'first_steps', 'ask_yourself']) if (!Array.isArray(value[key])) value[key] = [];
      // Comparison rows must name a paper that was found; cells are free text from abstracts.
      const rows = Array.isArray(value.comparison) ? value.comparison : [];
      value.comparison = rows.filter(row => { const ok = row && ids.has(row.id); if (!ok && row) dropped++; return ok; }).slice(0, 6);
      const c = value.contribution && typeof value.contribution === 'object' ? value.contribution : {};
      value.contribution = { types: (Array.isArray(c.types) ? c.types : []).map(t => String(t).toLowerCase()).filter(t => CONTRIBUTION.includes(t)), explain: typeof c.explain === 'string' ? c.explain : '' };
      value.skills = (Array.isArray(value.skills) ? value.skills : []).filter(k => k && typeof k.skill === 'string').map(k => ({ skill: k.skill, status: SKILL.includes(k.status) ? k.status : 'unclear', why: typeof k.why === 'string' ? k.why : '' })).slice(0, 8);
      value.your_idea = value.your_idea && typeof value.your_idea === 'object' ? value.your_idea : null;
      value.dropped = dropped;
      event.detail = `${value.novelty}; prior knowledge ${value.prior_knowledge}; ${value.feasibility}` + (dropped ? `; removed ${dropped} reference${dropped > 1 ? 's' : ''} to papers not in the results` : '');
      return value;
    });

    const links = citationLinks(works);
    signals.links = links.length;
    return { mode: 'idea', input, plan, works, links, signals, report, usage, events };
  }

  const api = { explore, abstractFromIndex, validateReport, citationLinks, NOVELTY, PRIOR, FEASIBLE, CONTRIBUTION };
  if (isNode) module.exports = api;
  else globalThis.CompassIdeas = api;
})();
