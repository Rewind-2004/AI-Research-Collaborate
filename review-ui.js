(() => {
  const names = { validity: 'Scientific validity', testing: 'Correctness and testing', repro: 'Reproducibility', reliability: 'Reliability', data: 'Data and security', alternatives: 'Creativity and alternatives' };
  const sample = {
    lenses: [
      ['validity', 'watch', 'Linear interpolation between observations is an assumption about the sensor.', 'Inspect an interval with a large sampling gap.'],
      ['testing', 'covered', 'The plan gives an independent area of 7 V·s.', 'Run both irregular-interval and negative-voltage cases.'],
      ['repro', 'watch', 'The sample points are recorded, but the software version is missing.', 'Save the command and revision beside the result.'],
      ['reliability', 'blind spot', 'The brief does not define the behavior for duplicate timestamps.', 'Try two samples with the same time and specify the expected error.'],
      ['data', 'covered', 'All three demonstration points are synthetic.', 'Check the source and sharing permissions before using field measurements.'],
      ['alternatives', 'watch', 'A trusted integration routine could provide a second comparison.', 'Pass the actual timestamps to an independent implementation.'],
    ].map(([id, status, evidence, check]) => ({ id, status, evidence, check })),
    actions: ['Check each actual interval width.', 'Run the 7 V·s case before scaling up.', 'Record how invalid timestamps are handled.'],
    options: [
      { title: 'Implement each trapezoid explicitly', assumptions: 'Linear interpolation between adjacent samples.', tradeoffs: 'Transparent arithmetic adds code to maintain.', requirements: 'Finite samples in time order.', check: 'Compare both partial areas with 1 and 6 V·s.' },
      { title: 'Use a tested numerical library', assumptions: 'The routine accepts nonuniform timestamps.', tradeoffs: 'Less implementation work adds a versioned dependency.', requirements: 'Pass time coordinates and record the library version.', check: 'Compare with the independent 7 V·s answer.' },
    ],
  };
  function element(tag, text) {
    const node = document.createElement(tag);
    node.textContent = text;
    return node;
  }
  function addDetail(container, label, value) {
    const line = element('p', '');
    line.append(element('strong', label + ' '), document.createTextNode(value));
    container.append(line);
  }

  globalThis.createCompassReview = function ({ getProject, save, choose, exampleBrief }) {
    const get = id => document.getElementById(id);
    const api = globalThis.CompassAI;
    const pending = new Map();
    const provider = get('ai-provider');
    function configure() {
      get('ai-key').value = '';
      const choice = provider.value;
      get('endpoint-field').hidden = !['custom', 'ollama'].includes(choice);
      get('ai-endpoint').value = choice === 'ollama' ? 'http://localhost:11434' : (choice === 'custom' ? get('ai-endpoint').value.replace(/^http:\/\/localhost:11434$/, '') : '');
      const presets = globalThis.CompassLLM ? globalThis.CompassLLM.presets : {};
      get('ai-model').value = presets[choice] ? presets[choice].model : '';
      showDestination();
    }
    function showDestination() {
      let destination;
      try {
        destination = globalThis.CompassLLM
          ? globalThis.CompassLLM.target({ provider: provider.value, endpoint: get('ai-endpoint').value }).url
          : api.endpoint(provider.value, get('ai-endpoint').value);
      } catch (error) { destination = error.message; }
      get('ai-destination').textContent = destination;
    }
    provider.onchange = configure;
    get('ai-endpoint').oninput = () => { get('ai-key').value = ''; showDestination(); };
    get('clear-key').onclick = () => { get('ai-key').value = ''; get('ai-key').focus(); };
    configure();

    function context(kind) {
      const project = getProject();
      const path = kind === 'steps' ? globalThis.ResearchCompass.selectedPath(project).map(node => ({
        kind: node.kind, title: node.title, note: node.note, outcome: node.outcome,
        evidence: node.evidence, criteria_at_run: node.verification,
      })) : undefined;
      return { task: project.brief, selected_path: path };
    }
    function identity(kind) {
      const project = getProject();
      return JSON.stringify([project.id, kind === 'steps' ? project.map.sel : null, context(kind)]);
    }
    function owner(kind) {
      const project = getProject();
      return kind === 'review' ? project : globalThis.ResearchCompass.selectedPath(project).at(-1);
    }
    const pane = kind => get(kind === 'review' ? 'ai-review-result' : 'ai-step-result');
    const status = kind => get(kind === 'review' ? 'review-status' : 'steps-status');
    const button = kind => get(kind === 'review' ? 'run-review' : 'run-steps');
    function display(kind) {
      const active = pending.get(kind);
      if (active && active.id !== identity(kind)) {
        active.controller.abort();
        pending.delete(kind);
        button(kind).disabled = false;
      }
      const box = pane(kind);
      box.replaceChildren();
      if (!pending.has(kind)) status(kind).textContent = '';
      const project = getProject();
      let record = owner(kind).aiResult;
      if (record?.basis !== JSON.stringify(context(kind))) record = null;
      if (!record && kind === 'review' && project.example &&
          Object.keys(exampleBrief).every(key => exampleBrief[key] === project.brief[key])) {
        record = { result: sample, source: 'Worked example · written in advance' };
      }
      if (!record) return;
      box.append(element('p', record.source));
      const data = record.result;
      if (kind === 'review') {
        for (const lens of data.lenses) {
          const card = element('article', '');
          card.className = 'finding';
          card.append(element('h4', names[lens.id] + ' · ' + lens.status), element('p', lens.evidence));
          addDetail(card, 'Check', lens.check);
          box.append(card);
        }
        box.append(element('h3', 'Do these first'));
        const list = document.createElement('ol');
        for (const action of data.actions) list.append(element('li', action));
        box.append(list, element('h3', 'Ways to proceed'));
      }
      for (const choice of (kind === 'review' ? data.options : data.steps)) {
        const card = element('article', '');
        card.className = 'choice';
        card.append(element('h4', choice.title));
        const fields = kind === 'review' ? ['assumptions','tradeoffs','requirements','check'] : ['rationale','check','outcomes','risk'];
        for (const field of fields) addDetail(card, field[0].toUpperCase() + field.slice(1), choice[field]);
        const select = element('button', kind === 'review' ? 'Choose this approach' : 'Add this next step');
        select.type = 'button';
        select.onclick = () => choose(kind, choice.title, fields.map(field => field + ': ' + choice[field]).join('\n'));
        card.append(select);
        box.append(card);
      }
    }
    async function run(kind) {
      if (pending.has(kind)) return;
      if (!get('task-form').reportValidity()) return;
      const config = { provider: provider.value, endpoint: get('ai-endpoint').value.trim(), key: get('ai-key').value.trim(), model: get('ai-model').value.trim() };
      try {
        api.endpoint(config.provider, config.endpoint);
        if ((api.needsKey(config.provider) && !config.key) || !config.model) throw new Error('Enter your API key and the model ID in the API tab.');
      } catch (error) {
        if (globalThis.CompassApp) globalThis.CompassApp.showTab('api');
        status(kind).textContent = error.message;
        get(!config.endpoint && config.provider === 'custom' ? 'ai-endpoint' : !config.model ? 'ai-model' : 'ai-key').focus();
        return;
      }
      const id = identity(kind);
      const controller = new AbortController();
      const verify = kind === 'review' && get('ai-verify').checked;
      pending.set(kind, { id, controller });
      button(kind).disabled = true;
      status(kind).textContent = 'Requesting an AI response…';
      const timeout = setTimeout(() => controller.abort(), 120000);
      try {
        const payload = context(kind);
        const basis = JSON.stringify(payload);
        let result = await api.request(config, kind, payload, { signal: controller.signal });
        if (verify && !controller.signal.aborted && id === identity(kind)) {
          status(kind).textContent = 'Checking the draft against your brief in a second request…';
          result = await api.request(config, kind, payload, { draft: result, signal: controller.signal });
        }
        if (id !== identity(kind) || controller.signal.aborted) return;
        owner(kind).aiResult = { basis, result, source: 'AI response · ' + config.model + (verify ? ' · two-pass review' : '') };
        save();
        display(kind);
        status(kind).textContent = 'Response ready.';
      } catch (error) {
        if (id === identity(kind) && pending.get(kind)?.controller === controller) {
          status(kind).textContent = controller.signal.aborted ? 'Request timed out. Try again.' : error.message;
        }
      } finally {
        clearTimeout(timeout);
        if (pending.get(kind)?.controller === controller) {
          pending.delete(kind);
          button(kind).disabled = false;
        }
      }
    }
    button('steps').onclick = () => run('steps');
    return { display, run };
  };
})();
