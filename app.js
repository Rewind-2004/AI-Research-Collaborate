/* The app shell: tabs, API connection, project files and the assistant.
   Model output is always inserted as text (textContent), never as HTML. */
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const LLM = globalThis.CompassLLM;
  const Context = globalThis.CompassContext;
  const Pipeline = globalThis.CompassPipeline;
  const Ideas = globalThis.CompassIdeas;

  function el(tag, attrs = {}, ...children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(attrs)) {
      if (value === undefined || value === null || value === false) continue;
      if (key === 'class') node.className = value;
      else if (key === 'text') node.textContent = value;
      else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
      else node.setAttribute(key, value === true ? '' : value);
    }
    for (const child of children.flat()) if (child !== null && child !== undefined && child !== false) node.append(child);
    return node;
  }
  const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;
  const safeUrl = url => { try { const u = new URL(url); return u.protocol === 'https:' ? u.href : null; } catch { return null; } };

  /* ---------------- tabs ---------------- */
  const tabs = [...document.querySelectorAll('.app-tabs [role="tab"]')];
  const panels = [...document.querySelectorAll('[role="tabpanel"]')];
  function activate(id) {
    for (const panel of panels) panel.hidden = panel.id !== id;
    for (const tab of tabs) {
      const on = tab.getAttribute('aria-controls') === id;
      tab.setAttribute('aria-selected', String(on));
      tab.tabIndex = on ? 0 : -1;
    }
  }
  function route() {
    const id = decodeURIComponent(location.hash.slice(1)) || 'assistant';
    const target = document.getElementById(id);
    const panel = (target && target.closest('[role="tabpanel"]')) || $('assistant');
    activate(panel.id);
    if (target && target !== panel) requestAnimationFrame(() => target.scrollIntoView({ block: 'start' }));
    else window.scrollTo(0, 0);
  }
  function showTab(id) {
    if (location.hash === '#' + id) route();
    else location.hash = id;
  }
  window.addEventListener('hashchange', route);
  $('t-assistant').parentElement.addEventListener('keydown', event => {
    const i = tabs.indexOf(document.activeElement);
    if (i < 0 || !['ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : (i + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
    tabs[next].focus();
    showTab(tabs[next].getAttribute('aria-controls'));
  });
  route();

  /* ---------------- API connection ---------------- */
  const provider = $('ai-provider');
  let connected = null; // the config that last answered, as a string
  function config() {
    return {
      provider: provider.value,
      endpoint: $('ai-endpoint').value.trim(),
      model: $('ai-model').value.trim(),
      key: $('ai-key').value.trim(),
      think: provider.value === 'ollama' ? !$('ai-think').checked : undefined,
    };
  }
  const fingerprint = c => JSON.stringify([c.provider, c.endpoint, c.model, Boolean(c.key)]);
  function configProblem(c = config()) {
    const preset = LLM.presets[c.provider];
    try { LLM.target(c); } catch (error) { return error.message; }
    if (!c.model) return 'Enter a model name in the API tab.';
    if (preset.needsKey && !c.key) return 'Enter your API key in the API tab.';
    return '';
  }
  function updateConnection() {
    const c = config();
    const ready = !configProblem(c);
    const ok = connected === fingerprint(c);
    const chip = $('conn-chip');
    chip.dataset.state = ok ? 'ok' : ready ? 'ready' : 'none';
    $('conn-text').textContent = ok ? 'Connected: ' + c.model : ready ? c.model + ' (not tested)' : 'No model connected';
    $('start-connect').classList.toggle('done', ok || ready);
    $('key-field').hidden = c.provider === 'ollama';
    $('think-field').hidden = c.provider !== 'ollama';
    renderProviderHelp(c.provider);
  }
  const HELP = {
    openai: () => [el('h3', { text: 'Getting an OpenAI key' }), el('p', {}, 'Create a key at ', el('a', { href: 'https://platform.openai.com/api-keys', text: 'platform.openai.com/api-keys' }), '. API use is billed separately from a ChatGPT subscription.')],
    anthropic: () => [el('h3', { text: 'Getting an Anthropic key' }), el('p', {}, 'Create a key at ', el('a', { href: 'https://console.anthropic.com/settings/keys', text: 'console.anthropic.com' }), '. API use is billed separately from a Claude subscription.')],
    gemini: () => [el('h3', { text: 'Getting a Gemini key' }), el('p', {}, 'Create a key in ', el('a', { href: 'https://aistudio.google.com/apikey', text: 'Google AI Studio' }), '. The page uses Gemini’s OpenAI-compatible endpoint.')],
    ollama: () => {
      const origin = location.origin;
      return [el('h3', { text: 'Using a model on your computer' }),
        el('ol', { class: 'help-steps' },
          el('li', {}, 'Install ', el('a', { href: 'https://ollama.com/download', text: 'Ollama' }), ' and download a model, for example ', el('code', { text: 'ollama pull gemma4:26b' }), '.'),
          el('li', {}, 'Allow this website to talk to Ollama, then quit Ollama and open it again:',
            el('p', { class: 'cmd-label', text: 'Windows (PowerShell)' }), el('pre', { text: `setx OLLAMA_ORIGINS "${origin}"` }),
            el('p', { class: 'cmd-label', text: 'macOS' }), el('pre', { text: `launchctl setenv OLLAMA_ORIGINS "${origin}"` }),
            el('p', { class: 'cmd-label', text: 'Linux' }), el('pre', { text: `sudo systemctl edit ollama   # add: Environment="OLLAMA_ORIGINS=${origin}"` })),
          el('li', { text: 'If your browser asks whether this site may access devices on your local network, allow it.' }),
          el('li', { text: 'Enter the model name exactly as `ollama list` shows it, then test the connection.' }))];
    },
    custom: () => [el('h3', { text: 'Other services' }), el('p', { text: 'Any service with an OpenAI-compatible chat completions endpoint works, as long as it accepts requests from a web page (CORS). Enter its base URL, for example https://your-provider.example/v1.' })],
  };
  let helpShown = '';
  function renderProviderHelp(name) {
    if (helpShown === name) return;
    helpShown = name;
    $('provider-help').replaceChildren(...HELP[name]());
  }
  for (const id of ['ai-provider', 'ai-endpoint', 'ai-model', 'ai-key', 'ai-think']) {
    $(id).addEventListener('input', updateConnection);
    $(id).addEventListener('change', updateConnection);
  }
  $('clear-key').addEventListener('click', () => setTimeout(updateConnection));
  $('test-connection').addEventListener('click', async () => {
    const c = config();
    const problem = configProblem(c);
    const status = $('conn-status');
    if (problem) { status.textContent = problem; return; }
    status.textContent = 'Sending a short test message…';
    $('test-connection').disabled = true;
    try {
      const reply = await LLM.chat(c, { system: 'Reply with the single word OK.', user: 'Say OK.', maxTokens: 50 });
      connected = fingerprint(c);
      status.textContent = `Connected. ${c.model} replied in ${(reply.ms / 1000).toFixed(1)} s. Go to the Assistant tab to start.`;
    } catch (error) {
      connected = null;
      status.textContent = error.message;
    } finally {
      $('test-connection').disabled = false;
      updateConnection();
    }
  });
  updateConnection();

  /* ---------------- Python runner ---------------- */
  let runner = null;
  function getRunner() {
    runner ||= new globalThis.CompassRunner.PyRunner({ onProgress: message => { $('py-status').textContent = message; if (busy) $('run-status').textContent = message; } });
    return runner;
  }
  $('py-load').addEventListener('click', async () => {
    $('py-status').textContent = 'Downloading Python…';
    $('py-load').disabled = true;
    try { const info = await getRunner().start(); $('py-status').textContent = 'Python is ready in this page (Pyodide ' + info.version + ').'; }
    catch (error) { $('py-status').textContent = 'Python could not start: ' + error.message; }
    finally { $('py-load').disabled = false; }
  });

  /* ---------------- project ---------------- */
  const PROJECT_KEY = 'compass-app-project-v1';
  const project = { files: [] };
  try { Object.assign(project, JSON.parse(localStorage.getItem(PROJECT_KEY) || '{}'), { files: [] }); } catch { /* ignore */ }
  for (const [field, id] of [['name', 'p-name'], ['question', 'p-question'], ['conventions', 'p-conventions']]) {
    $(id).value = project[field] || '';
    $(id).addEventListener('input', () => {
      project[field] = $(id).value;
      try { localStorage.setItem(PROJECT_KEY, JSON.stringify({ name: project.name, question: project.question, conventions: project.conventions })); } catch { /* storage may be off */ }
      updateProjectChip();
    });
  }
  async function readFiles(fileList, fromFolder) {
    const list = [...fileList];
    $('p-status').textContent = `Reading ${plural(list.length, 'file')}…`;
    const strip = fromFolder && list.length && list.every(f => (f.webkitRelativePath || '').includes('/'));
    let budget = 60 * 1024 * 1024;
    const out = [];
    for (const file of list.slice(0, 3000)) {
      let path = file.webkitRelativePath || file.name;
      if (strip) path = path.split('/').slice(1).join('/');
      const status = Context.wanted(path, file.size);
      if (status === 'skip') continue;
      let text = null, partial = false;
      if (status !== 'binary' && budget > 0) {
        if (file.size > 2 * 1024 * 1024) { text = await file.slice(0, 65536).text(); partial = true; }
        else text = await file.text();
        budget -= text.length;
      }
      out.push({ path, size: file.size, text, partial });
    }
    const known = new Map(project.files.map(f => [f.path, f]));
    for (const f of out) known.set(f.path, f);
    project.files = [...known.values()].sort((a, b) => a.path.localeCompare(b.path));
    renderFileMap();
  }
  function renderFileMap() {
    const entries = Context.buildMap(project.files);
    const box = $('p-map');
    box.replaceChildren();
    $('p-clear').hidden = !project.files.length;
    if (!project.files.length) { $('p-status').textContent = 'No files added. Files stay in this browser and are forgotten when you reload.'; updateProjectChip(); return; }
    const py = entries.filter(e => /\.py$|\.ipynb$/i.test(e.path)).length;
    const data = entries.filter(e => /\.(csv|tsv|dat|txt)$/i.test(e.path)).length;
    $('p-status').textContent = `${plural(entries.length, 'file')}: ${plural(py, 'code file')}, ${plural(data, 'data file')}. This is the map the assistant reads.`;
    const list = el('ul', { class: 'map-list' });
    for (const e of entries.slice(0, 400)) {
      list.append(el('li', {}, el('span', { class: 'map-path', text: e.path }), el('span', { class: 'map-size', text: Context.human(e.size) + (e.status === 'binary' ? ', not read' : '') }),
        e.summary ? el('pre', { class: 'map-summary', text: e.summary }) : null));
    }
    if (entries.length > 400) list.append(el('li', { text: `…and ${entries.length - 400} more` }));
    box.append(list);
    updateProjectChip();
  }
  $('p-pick-folder').addEventListener('click', () => $('p-folder').click());
  $('p-pick-files').addEventListener('click', () => $('p-files').click());
  $('p-folder').addEventListener('change', event => { readFiles(event.target.files, true); event.target.value = ''; });
  $('p-files').addEventListener('change', event => { readFiles(event.target.files, false); event.target.value = ''; });
  $('p-clear').addEventListener('click', () => { project.files = []; renderFileMap(); });
  function updateProjectChip() {
    const chip = $('project-chip');
    chip.replaceChildren();
    const hasBrief = Boolean(project.name || project.question || project.conventions);
    if (project.files.length || hasBrief) {
      chip.append(`Using ${project.files.length ? 'your project files (' + project.files.length + ')' : ''}${project.files.length && hasBrief ? ' and ' : ''}${hasBrief ? 'project brief' : ''}. `, el('a', { href: '#project', text: 'Change' }));
    } else chip.append('Working on part of a larger project? ', el('a', { href: '#project', text: 'Add your project files' }), ' so the code fits the rest.');
  }
  updateProjectChip();

  /* ---------------- assistant ---------------- */
  const MODES = {
    write: { label: 'What should the code do?', button: 'Write and test', placeholder: 'Name the inputs (with units) and what you want back. Example: fit counts = A·exp(−t/τ) to a table with columns t (seconds) and counts; return A and τ.' },
    check: { label: 'What should it do?', button: 'Check the code', placeholder: 'Describe what the code is for, in your words. Example: area under voltage over time; readings come at irregular times.' },
    idea: { label: 'Your research idea or question', button: 'Explore the idea', placeholder: 'Example: use dead-time-corrected counts to estimate half-lives below one second with a small detector.' },
  };
  const mode = () => document.querySelector('input[name="mode"]:checked').value;
  function applyMode() {
    const m = mode();
    for (const node of document.querySelectorAll('[data-modes]')) node.hidden = !node.dataset.modes.split(' ').includes(m);
    $('q-task-label').textContent = MODES[m].label;
    $('q-task').placeholder = MODES[m].placeholder;
    $('run').textContent = MODES[m].button;
  }
  for (const radio of document.querySelectorAll('input[name="mode"]')) radio.addEventListener('change', applyMode);
  applyMode();

  let busy = false;
  let controller = null;
  $('stop').addEventListener('click', () => controller && controller.abort());

  $('composer').addEventListener('submit', async event => {
    event.preventDefault();
    if (busy) return;
    const m = mode();
    const status = $('run-status');
    const task = $('q-task').value.trim();
    const code = $('q-code').value;
    if (m === 'check' && !code.trim()) { status.textContent = 'Paste the code you want checked.'; $('q-code').focus(); return; }
    if (m !== 'check' && !task) { status.textContent = m === 'idea' ? 'Describe your idea first.' : 'Describe what the code should do.'; $('q-task').focus(); return; }
    const c = config();
    const problem = configProblem(c);
    if (problem) { status.replaceChildren(problem + ' ', el('a', { href: '#api', text: 'Open the API tab' })); return; }

    busy = true;
    controller = new AbortController();
    $('run').disabled = true;
    $('stop').hidden = false;
    status.textContent = '';
    $('output-empty').hidden = true;
    $('result').hidden = true;
    const progress = $('progress');
    progress.hidden = false;
    progress.replaceChildren(el('p', { class: 'progress-title', text: 'Working…' }), el('ol', { class: 'steps-live', id: 'steps-live' }));
    const onEvent = (_, events) => renderSteps($('steps-live'), events);
    const input = { project: { name: project.name, question: project.question, conventions: project.conventions }, files: project.files, depth: $('q-depth').value, knownCase: $('q-known').value.trim() };
    const deps = { config: c, runner: getRunner(), signal: controller.signal, onEvent };
    try {
      let result;
      if (m === 'write') result = await Pipeline.writeCode({ ...input, task }, deps);
      else if (m === 'check') result = await Pipeline.checkCode({ ...input, code, description: task }, deps);
      else result = await Ideas.explore({ idea: task, background: $('q-background').value.trim(), openAlexKey: $('oa-key').value.trim() }, { ...deps, fetchImpl: (url, init) => fetch(url, init) });
      connected = fingerprint(c);
      updateConnection();
      progress.hidden = true;
      showResult(result, false);
    } catch (error) {
      const stopped = error.name === 'AbortError' || controller.signal.aborted;
      progress.querySelector('.progress-title').textContent = stopped ? 'Stopped.' : 'Something went wrong';
      progress.append(el('p', { class: 'error-box', text: stopped ? 'You stopped the run. Change the request and run it again.' : error.message }));
      if (!stopped && /reach|HTTP|key|model/i.test(error.message)) progress.append(el('p', {}, el('a', { href: '#api', text: 'Check the API tab' })));
    } finally {
      busy = false;
      $('run').disabled = false;
      $('stop').hidden = true;
      status.textContent = '';
    }
  });

  /* ---------------- examples ---------------- */
  const EXAMPLE_INPUT = {
    write: { task: 'Integrate voltage readings over time with the trapezoid rule, using the real timestamps. Inputs: t, times in seconds, and v, voltages in volts. Return the area in V·s.', known: 'Readings (0 s, 0 V), (1 s, 2 V) and (4 s, 2 V) give 1 + 6 = 7 V·s.' },
    check: { code: 'import math\n\ndef remaining_fraction(t, half_life):\n    """Fraction of a radioactive sample left after time t."""\n    k = math.log10(2) / half_life\n    return math.exp(-k * t)\n', task: 'Fraction of a radioactive sample remaining after time t, given its half-life in the same units.', known: 'After one half-life 0.5 remains; after two half-lives 0.25 remains.' },
    idea: { task: 'Use dead-time-corrected detector counts to estimate half-lives shorter than one second with a small undergraduate-lab detector.', background: 'Undergraduate physics lab instructor; comfortable with Python and numpy.' },
  };
  for (const button of document.querySelectorAll('[data-example]')) {
    button.addEventListener('click', () => {
      const kind = button.dataset.example;
      document.querySelector(`input[name="mode"][value="${kind}"]`).checked = true;
      applyMode();
      const x = EXAMPLE_INPUT[kind];
      $('q-task').value = x.task || '';
      $('q-known').value = x.known || '';
      $('q-code').value = x.code || '';
      $('q-background').value = x.background || '';
      const canned = globalThis.CompassExamples && globalThis.CompassExamples[kind];
      if (canned && configProblem()) showResult(canned, true);
      else $('run-status').textContent = configProblem() ? 'Example filled in. Connect a model in the API tab to run it.' : 'Example filled in. Press “' + MODES[kind].button + '” to run it.';
    });
  }

  /* ---------------- rendering ---------------- */
  const ICON = { done: '✓', pass: '✓', running: '', failed: '✗', fail: '✗', error: '✗', timeout: '✗', warn: '!', flaky: '!', skipped: '–', broken: '–' };
  function renderSteps(list, events) {
    const latest = new Map();
    for (const e of events) latest.set(e.id, e);
    list.replaceChildren(...[...latest.values()].map(e => el('li', { class: 'step-' + e.status },
      el('span', { class: 'step-icon', 'aria-hidden': 'true', text: ICON[e.status] || '' }),
      el('span', { class: 'step-body' },
        el('span', { class: 'step-label', text: e.label + (e.status === 'running' ? '…' : '') }),
        e.detail ? el('span', { class: 'step-detail', text: e.detail }) : null),
      e.ms ? el('span', { class: 'step-time', text: (e.ms / 1000).toFixed(1) + ' s' }) : null)));
  }

  function copyButton(getText, label = 'Copy') {
    const button = el('button', { type: 'button', class: 'small', text: label });
    button.addEventListener('click', async () => {
      try { await navigator.clipboard.writeText(getText()); button.textContent = 'Copied'; }
      catch { button.textContent = 'Select the text and copy it'; }
      setTimeout(() => { button.textContent = label; }, 1800);
    });
    return button;
  }
  function downloadButton(name, getText, label) {
    const button = el('button', { type: 'button', class: 'small', text: label });
    button.addEventListener('click', () => {
      const url = URL.createObjectURL(new Blob([getText()], { type: 'text/x-python' }));
      const a = el('a', { href: url, download: name });
      document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    });
    return button;
  }
  function codeBlock(code) {
    const lines = code.replace(/\n$/, '').split('\n');
    return el('pre', { class: 'code-view' }, el('code', {}, ...lines.map((line, i) => el('span', { class: 'ln', 'data-n': String(i + 1), text: line + '\n' }))));
  }
  function diffLines(a, b) {
    const x = a.replace(/\n$/, '').split('\n'), y = b.replace(/\n$/, '').split('\n');
    const n = x.length, m = y.length;
    const dp = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i][j] = x[i] === y[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    const out = [];
    let i = 0, j = 0;
    while (i < n && j < m) {
      if (x[i] === y[j]) { out.push([' ', x[i]]); i++; j++; }
      else if (dp[i + 1][j] >= dp[i][j + 1]) out.push(['-', x[i++]]);
      else out.push(['+', y[j++]]);
    }
    while (i < n) out.push(['-', x[i++]]);
    while (j < m) out.push(['+', y[j++]]);
    return out;
  }
  function diffBlock(a, b) {
    return el('pre', { class: 'code-view diff' }, el('code', {}, ...diffLines(a, b).map(([sign, line]) =>
      el('span', { class: sign === '+' ? 'add' : sign === '-' ? 'del' : 'same', text: sign + ' ' + line + '\n' }))));
  }
  function section(title, ...children) {
    return el('section', { class: 'res-section' }, el('h3', { text: title }), ...children);
  }
  function details(summary, ...children) {
    return el('details', { class: 'res-details' }, el('summary', { text: summary }), ...children);
  }
  function howMade(result) {
    const list = el('ol', { class: 'steps-live done' });
    renderSteps(list, result.events);
    const calls = el('div', { class: 'calls' });
    for (const e of result.events) for (const [i, c] of (e.calls || []).entries()) {
      calls.append(details(`${e.label}: request ${i + 1}`, el('p', { class: 'small-label', text: 'Sent to the model' }), el('pre', { class: 'raw', text: c.prompt }),
        el('p', { class: 'small-label', text: 'Reply' }), el('pre', { class: 'raw', text: c.reply || '(none)' })));
    }
    const u = result.usage || {};
    return details('How this was made', list,
      el('p', { class: 'note', text: `${plural(u.calls || 0, 'model request')}, about ${Math.round((u.input || 0) / 100) / 10}k tokens sent and ${Math.round((u.output || 0) / 100) / 10}k received. Every prompt and reply is below.` }),
      calls);
  }

  function testsFile(result) {
    const helpers = '# Helpers used by these tests (copied from Research Compass).\nimport math\n\ndef _plain(v):\n    if hasattr(v, "tolist") and not isinstance(v, (str, bytes)):\n        v = v.tolist()\n    if isinstance(v, tuple):\n        v = list(v)\n    return [_plain(x) for x in v] if isinstance(v, list) else v\n\ndef check_close(actual, expected, rel=1e-6, abs=0.0, label=""):\n    a, b = _plain(actual), _plain(expected)\n    if isinstance(a, list) and isinstance(b, list):\n        assert len(a) == len(b), f"{label}: length {len(a)}, expected {len(b)}"\n        for x, y in zip(a, b):\n            check_close(x, y, rel, abs, label)\n        return\n    assert math.isclose(float(a), float(b), rel_tol=rel, abs_tol=abs), f"{label}: got {a!r}, expected {b!r}"\n\ndef check_equal(actual, expected, label=""):\n    assert _plain(actual) == _plain(expected), f"{label}: got {actual!r}, expected {expected!r}"\n\ndef check_true(condition, label=""):\n    assert condition, label or "condition was false"\n\ndef check_raises(exception_types, function, *args, **kwargs):\n    try:\n        function(*args, **kwargs)\n    except exception_types:\n        return\n    raise AssertionError(f"did not raise {exception_types}")\n';
    return `# Tests written by Research Compass for ${result.spec ? result.spec.function : 'your function'}.\n# Save the code as solution.py next to this file, then run:  python -m pytest ${'test_solution.py'}\nfrom solution import *  # noqa: F401,F403\n\n${helpers}\n\n${result.tests || ''}`;
  }

  function showResult(result, canned) {
    const box = $('result');
    box.hidden = false;
    $('output-empty').hidden = true;
    $('progress').hidden = true;
    box.replaceChildren();
    if (canned) box.append(el('p', { class: 'canned', text: 'Example result, prepared in advance with scripted model replies so you can see what you get. The code and tests were really run. Connect a model in the API tab to run your own.' }));
    if (result.mode === 'idea') box.append(...renderIdea(result));
    else box.append(...renderCode(result));
    box.append(howMade(result));
    box.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }

  function verdictFor(result) {
    const total = result.results.length;
    const passed = result.results.filter(r => r.status === 'pass').length;
    if (result.notice) return { cls: result.script && result.script.ok ? 'attention' : 'failed', line: result.script && result.script.ok ? 'Your script ran, but it has nothing to test' : 'Your script stopped with an error' };
    if (result.loadError) return { cls: 'failed', line: 'The code could not run' };
    if (!total) return { cls: 'failed', line: 'No checks could run' };
    const decisions = (result.unsure || []).length + (result.findings || []).filter(f => f.verified === 'confirmed' && !f.fixed).length + result.results.filter(r => r.status === 'flaky').length;
    const tail = decisions ? `${plural(decisions, 'item needs', 'items need')} your decision, below.` : '';
    if (result.mode === 'check') {
      const originalFailures = (result.initial || []).filter(r => r.status !== 'pass').length;
      const reviewed = (result.findings || []).filter(f => f.verified === 'confirmed').length;
      if (originalFailures || reviewed) {
        const line = originalFailures ? `Your code failed ${originalFailures} of ${plural(result.initial.length, 'check')}` : `The review found ${plural(reviewed, 'problem')} in your code`;
        const more = originalFailures && reviewed ? `The review found ${plural(reviewed, 'more problem')}. ` : '';
        const fix = passed === total ? `The suggested fix passes all ${plural(total, 'check')}.` : `The suggested fix passes ${passed} of ${plural(total, 'check')}.`;
        return { cls: 'attention', line, alert: `${more}${fix} ${tail}` };
      }
      if (passed === total) return { cls: decisions ? 'attention' : 'passed', line: `Your code passed all ${plural(total, 'check')}`, alert: tail };
    }
    if (passed === total) return { cls: decisions ? 'attention' : 'passed', line: `Passed all ${plural(total, 'check')}`, alert: tail };
    return { cls: 'attention', line: `${passed} of ${plural(total, 'check')} passed`, alert: 'The failing checks and what to do are below.' };
  }
  const sentence = text => { const t = String(text || '').trim(); return t ? t[0].toUpperCase() + t.slice(1) : t; };

  function renderCode(result) {
    const out = [];
    const v = verdictFor(result);
    const facts = [];
    const accepted = (result.rounds || []).filter(r => r.accepted).length;
    if (accepted) facts.push(`${plural(accepted, 'fix', 'fixes')} applied.`);
    const rejected = (result.rounds || []).filter(r => !r.accepted).length;
    if (rejected) facts.push(`${plural(rejected, 'fix attempt was', 'fix attempts were')} rejected because ${rejected === 1 ? 'it' : 'they'} broke or fixed nothing.`);
    if ((result.removed || []).length) facts.push(`${plural(result.removed.length, 'test was', 'tests were')} removed because ${result.removed.length === 1 ? 'it was' : 'they were'} wrong.`);
    const confirmed = (result.findings || []).filter(f => f.verified === 'confirmed');
    if (result.findings && result.depth !== 'Quick' && !result.notice) facts.push(confirmed.length ? `Review: ${plural(confirmed.length, 'problem')} confirmed by a failing test${confirmed.every(f => f.fixed) ? ', all fixed' : confirmed.some(f => f.fixed) ? ', some fixed' : ''}.` : 'Review: no problem that changes a result was confirmed.');
    out.push(el('div', { class: 'verdict ' + v.cls }, el('p', { class: 'verdict-line', text: v.line }), v.alert ? el('p', { class: 'verdict-alert', text: v.alert }) : null, facts.length ? el('p', { class: 'verdict-sub', text: facts.join(' ') }) : null));
    if (result.mode === 'check' && (result.initial || []).some(r => r.status !== 'pass')) {
      const titles = new Map(result.results.map(r => [r.name, r]));
      out.push(section('What went wrong in your code', el('ul', { class: 'confirm' }, ...result.initial.filter(r => r.status !== 'pass').map(r => {
        const now = titles.get(r.name);
        return el('li', {}, el('strong', { text: (now ? now.label + ': ' : '') + Pipeline.readable(r.name) + '. ' }), el('span', { class: 'chk-msg inline', text: r.message.split('\n').slice(-2).join(' ') }));
      }))));
    }

    if (result.notice) {
      out.push(section('What happened', el('p', { text: result.notice }), el('pre', { class: 'raw', text: (result.script.stdout || '') + (result.script.error ? '\n' + result.script.error : '') || '(no output)' })));
      return out;
    }
    if (result.loadError) out.push(section('The error', el('pre', { class: 'raw', text: result.loadError })));

    // Code first.
    const name = (result.spec && result.spec.function) || 'solution';
    const changed = result.mode === 'check' && result.original && result.original.trim() !== result.code.trim();
    const codeBox = el('div', { class: 'code-box' });
    const views = changed ? { 'Fixed version': () => codeBlock(result.code), 'What changed': () => diffBlock(result.original, result.code), 'Your original': () => codeBlock(result.original) } : null;
    const head = el('div', { class: 'code-head' }, el('h3', { text: result.mode === 'check' ? (changed ? 'Suggested fix' : 'Your code') : 'Code' }),
      el('div', { class: 'code-actions' }, copyButton(() => result.code, 'Copy code'), downloadButton(name + '.py', () => result.code, 'Download .py')));
    codeBox.append(head);
    if (views) {
      const bar = el('div', { class: 'seg', role: 'group', 'aria-label': 'Code view' });
      const holder = el('div');
      for (const [label, make] of Object.entries(views)) {
        const b = el('button', { type: 'button', class: 'small', text: label, 'aria-pressed': 'false' });
        b.addEventListener('click', () => { for (const x of bar.children) x.setAttribute('aria-pressed', String(x === b)); holder.replaceChildren(make()); });
        bar.append(b);
      }
      codeBox.append(bar, holder);
      bar.children[0].click();
    } else codeBox.append(codeBlock(result.code));
    out.push(codeBox);

    // How to use it.
    if (result.spec) {
      const s = result.spec;
      const rows = (s.inputs || []).map(i => el('tr', {}, el('th', { scope: 'row', text: i.name || '' }), el('td', { text: [i.meaning, i.units ? '[' + i.units + ']' : '', i.type ? '(' + i.type + ')' : ''].filter(Boolean).join(' ') })));
      out.push(section('How to use it', el('pre', { class: 'sig', text: s.signature }), s.summary ? el('p', { text: s.summary }) : null,
        rows.length ? el('table', { class: 'io' }, el('tbody', {}, ...rows, s.returns ? el('tr', {}, el('th', { scope: 'row', text: 'returns' }), el('td', { text: s.returns })) : null)) : null));
    }

    // What to confirm.
    const confirmItems = [];
    for (const f of confirmed.filter(f => !f.fixed)) confirmItems.push(el('li', {}, el('strong', { text: f.title + '. ' }), (f.note || f.why || '') + ' ', details('The failing test', el('pre', { class: 'raw', text: f.test + '\n\n' + (f.result ? f.result.message : '') }))));
    for (const u of result.unsure || []) confirmItems.push(el('li', {}, el('strong', { text: 'Check “' + (u.title || u.name) + '” failed, and it is unclear what the right answer is. ' }), u.reason || ''));
    for (const r of result.results.filter(r => r.status === 'flaky')) confirmItems.push(el('li', { text: `“${r.title}” passed on one run and failed on another. Look for randomness or state that carries over between calls.` }));
    for (const a of (result.spec && result.spec.assumptions) || []) confirmItems.push(el('li', { text: 'Assumed: ' + a }));
    for (const q of [...((result.spec && result.spec.questions) || []), ...(result.openQuestions || [])]) confirmItems.push(el('li', { text: sentence(q) }));
    if (!result.input || !result.input.knownCase) confirmItems.push(el('li', { text: 'You did not give a case with a known answer. Add one and run again: it is the strongest single check.' }));
    if (confirmItems.length) out.push(section('Confirm before you rely on it', el('ul', { class: 'confirm' }, ...confirmItems)));

    // Checks.
    const checkList = el('ul', { class: 'checks' });
    for (const r of result.results) {
      checkList.append(el('li', { class: 'chk chk-' + r.status },
        el('span', { class: 'chk-icon', 'aria-hidden': 'true', text: ICON[r.status] || '?' }),
        el('div', {},
          el('p', {}, el('span', { class: 'chk-kind', text: r.label }), ' ', el('span', { text: r.title }), el('span', { class: 'sr-only', text: ' — ' + r.status })),
          r.status !== 'pass' ? el('p', { class: 'chk-msg', text: r.message.split('\n').slice(-3).join('\n') }) : null,
          r.source ? details('Test code', el('pre', { class: 'raw', text: r.source })) : null)));
    }
    out.push(section(`Checks it was run on (${result.results.filter(r => r.status === 'pass').length} of ${result.results.length} passed)`, checkList,
      el('div', { class: 'row' }, downloadButton('test_solution.py', () => testsFile(result), 'Download the tests'))));

    if ((result.removed || []).length) {
      out.push(details(`${plural(result.removed.length, 'test')} removed`, el('ul', { class: 'confirm' }, ...result.removed.map(r => el('li', {}, el('strong', { text: Pipeline.readable(r.name) + '. ' }), r.reason, r.work ? el('pre', { class: 'raw', text: 'Recomputed: ' + r.work }) : null)))));
    }
    const fixedFindings = confirmed.filter(f => f.fixed);
    if (fixedFindings.length) out.push(section('Problems the review found and fixed', el('ul', { class: 'confirm' }, ...fixedFindings.map(f => el('li', {}, el('strong', { text: `${f.title} (line ${f.line}, ${f.severity || 'important'}). ` }), f.why || '')))));
    const unconfirmed = (result.findings || []).filter(f => f.verified !== 'confirmed');
    if (unconfirmed.length) {
      out.push(details(`${plural(unconfirmed.length, 'review suggestion')} not confirmed by a test (hidden)`, el('p', { class: 'note', text: 'Each suggestion came with a test meant to fail if the problem were real. These tests passed or could not run, so the suggestions are probably wrong. They are listed for completeness.' }),
        el('ul', { class: 'confirm' }, ...unconfirmed.map(f => el('li', {}, el('strong', { text: f.title + '. ' }), (f.note || f.why || '') + ` (${f.verified})`)))));
    }
    if (result.agreement) out.push(el('p', { class: 'note', text: `Two versions were written independently: version 1 passed ${Math.max(result.agreement.first, 0)} and version 2 passed ${Math.max(result.agreement.second, 0)} of ${result.agreement.total} checks; they agreed on ${result.agreement.same}.` }));
    if (result.context && result.context.length) out.push(el('p', { class: 'note', text: 'Project files read: ' + result.context.map(f => f.path + ' (' + f.why + ')').join('; ') }));
    return out;
  }

  function renderIdea(result) {
    const r = result.report;
    const out = [];
    const rating = (label, value) => el('div', { class: 'rating' }, el('p', { class: 'rating-label', text: label }), el('p', { class: 'rating-value', text: value }));
    out.push(el('div', { class: 'verdict idea ' + (/intractable|high risk/.test(r.feasibility) ? 'failed' : 'passed') },
      el('div', { class: 'ratings' }, rating('Has it been done?', r.novelty), rating('Prior knowledge', r.prior_knowledge), rating('Feasibility', r.feasibility))));
    if (r.warning) out.push(el('p', { class: 'warning-box', text: r.warning }));
    out.push(el('p', { class: 'idea-summary', text: r.summary }));
    const byId = new Map(result.works.map(w => [w.id, w]));
    const workItem = (w, extra) => {
      const url = safeUrl(w.url);
      return el('li', {}, url ? el('a', { href: url, rel: 'noopener', target: '_blank', text: w.title }) : el('span', { text: w.title }),
        el('span', { class: 'work-meta', text: ` ${[w.authors && w.authors.length ? w.authors.join(', ') : '', w.year, w.venue, w.cited != null ? 'cited ' + w.cited + ' times' : ''].filter(Boolean).join(', ')}` }),
        extra ? el('p', { text: extra }) : null);
    };
    if (r.closest.length) out.push(section('Closest prior work', el('ul', { class: 'works' }, ...r.closest.map(c => workItem(byId.get(c.id), c.relation)))));
    if (r.gaps.length) out.push(section('What still looks open', el('ul', {}, ...r.gaps.map(g => el('li', { text: g })))));
    if (r.first_steps.length) out.push(section('First steps', el('ol', {}, ...r.first_steps.map(g => el('li', { text: g })))));
    if (r.reading.length) out.push(section('Read first', el('ul', { class: 'works' }, ...r.reading.map(c => workItem(byId.get(c.id), c.why)))));
    if (r.ask_yourself.length) out.push(section('Questions to settle before you start', el('ul', {}, ...r.ask_yourself.map(g => el('li', { text: g })))));
    const s = result.signals;
    out.push(details('Search details',
      el('ul', {}, ...s.counts.map(c => el('li', { text: `“${c.query}”: ${c.count ?? 'unknown'} matching papers in ${c.source || 'the index'}${c.note ? ' (' + c.note + ')' : ''}` }))),
      el('p', { class: 'note', text: `${s.recent} of the ${s.total} papers shown to the model are from the last three years.${r.dropped ? ` The model mentioned ${plural(r.dropped, 'paper')} that the search did not return; ${r.dropped === 1 ? 'it was' : 'they were'} removed.` : ''} ${r.coverage || ''}` }),
      el('p', { class: 'small-label', text: 'All papers found' }), el('ol', { class: 'works' }, ...result.works.map(w => workItem(w)))));
    return out;
  }

  globalThis.CompassApp = { showTab, showResult };
})();
