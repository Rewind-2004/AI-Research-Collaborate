(function browserMain() {
  const compass = globalThis.ResearchCompass;
  const checks = globalThis.CompassChecks;
  const get = id => document.getElementById(id);
  const storage = {
    get length() { return localStorage.length; },
    key(index) { return localStorage.key(index); },
    getItem(key) { return localStorage.getItem(key); },
    setItem(key, value) { localStorage.setItem(key, value); },
  };
  const kindLabels = { project: 'Project', decision: 'Decision', result: 'Result' };
  const exampleBrief = {
    title: 'Integrate irregular sensor measurements',
    question: 'How much signal accumulated over the first four seconds?',
    plan: 'Integrate voltage samples (0 s, 0 V), (1 s, 2 V), and (4 s, 2 V) using piecewise linear interpolation. Return the signed area in V·s.',
    check: 'Calculate each trapezoid by hand using its own width: 1 V·s from 0–1 s and 6 V·s from 1–4 s.',
    expected: '7 V·s, within 1e-9 V·s',
    stage: 'paper',
  };
  const stageGuidance = {
    explore: 'Start with one small sanity check and write down what you assume.',
    prototype: 'Add a known-answer case and an edge case before the prototype grows.',
    paper: 'Record units, exact inputs, versions, the run command and the expected tolerance.',
    tool: 'Check how a new user installs, runs and diagnoses a failed check.',
  };
  const lensQuestions = [
    ['Scientific validity', 'Which scientific assumption would change the result if it were wrong?'],
    ['Correctness', 'Can you compute a small expected answer independently of the new code?'],
    ['Reproducibility', 'Could someone rerun the check with the inputs, settings and instructions you recorded?'],
    ['Reliability', 'Which invalid input or silent failure must the code report clearly?'],
    ['Data handling', 'Which files, identifiers or credentials should stay out of prompts and shared records?'],
    ['Alternatives', 'Would a trusted implementation or a simpler method answer the same question?'],
  ];
  const workspace = compass.loadWorkspace(storage);
  let project = workspace.projects.find(item => item.id === workspace.activeId) ?? compass.createProject();
  let promptPrepared = false;
  const review = globalThis.createCompassReview({
    getProject: () => project, save: saveProject, exampleBrief,
    choose(kind, title, note) {
      const parent = kind === 'review' ? project.map.nodes.find(node => !node.parent).id : project.map.sel;
      project.map.sel = addEntry(parent, { kind: 'decision', title, note });
      saveProject();
      drawMap();
      renderBranch();
      get('map').scrollIntoView({ block: 'start' });
    },
  });

  function saveProject() {
    const priorCount = workspace.projects.length;
    const priorId = project.id;
    if (!workspace.projects.includes(project)) workspace.projects.push(project);
    workspace.activeId = project.id;
    const result = compass.saveWorkspaceResult(storage, workspace);
    const messages = [];
    if (project.example) messages.push('Worked example: everything below is filled in for you. Look through steps 1 to 4, then choose Start new project to use your own task.');
    if (project.conflictCopy) messages.push('A newer edit exists in another tab. This copy keeps your changes.');
    if (result === 'deleted') messages.push('This project was deleted in another tab. Download your current branch to keep these edits before reloading.');
    if (result === 'unavailable') messages.push('Browser storage is unavailable. Download your branch before closing this page.');
    get('project-status').textContent = messages.join(' ');
    if (project.id !== priorId || workspace.projects.length !== priorCount) renderPicker();
  }

  function renderPicker() {
    const picker = get('project-picker');
    const options = workspace.projects.map(item => new Option(
      `${item.brief.title || 'Untitled project'}${item.example ? ' (worked example)' : ''}${item.conflictCopy ? ' (separate edit)' : ''}`, item.id,
    ));
    if (!workspace.projects.includes(project)) options.unshift(new Option('Untitled project', project.id));
    picker.replaceChildren(...options);
    picker.value = project.id;
  }

  function openProject(item) {
    project = item;
    for (const field of compass.FIELDS) get(`f-${field}`).value = project.brief[field];
    get('task-status').textContent = '';
    get('review-prompt-status').textContent = '';
    get('task-copy-status').textContent = '';
    get('code-copy-status').textContent = '';
    get('branch-copy-status').textContent = '';
    get('entry-status').textContent = '';
    get('entry-form').reset();
    updateEntryFields();
    promptPrepared = false;
    renderTask();
    renderPicker();
    drawMap();
    renderBranch();
  }

  function addEntry(parent, entry) {
    const node = { ...entry, id: compass.newId(), parent };
    project.map.nodes.push(node);
    return node.id;
  }

  function loadExample() {
    const existing = workspace.projects.find(item => item.example);
    if (existing) {
      openProject(existing);
      saveProject();
      return;
    }
    openProject(compass.createProject(exampleBrief, null, true));
    const root = project.map.sel;
    const uniform = addEntry(root, { kind: 'decision', title: 'Use a fixed one-second step', note: 'Assume one second between every pair of samples.' });
    const verification = compass.captureVerification(project.brief);
    addEntry(uniform, { kind: 'result', title: 'Fixed step gave 3 V·s', note: 'It treated the last interval as one second. The expected area is 7 V·s.', outcome: 'fail', message: "AssertionError: integrate([(0, 0), (1, 2), (4, 2)], time_unit='s') returned 3.0, expected 7.0", evidence: 'Hand check on the three sample points.', verification });
    const irregular = addEntry(root, { kind: 'decision', title: 'Use the actual time intervals', note: 'Compute each interval width from its timestamps.' });
    project.map.sel = addEntry(irregular, { kind: 'result', title: 'Interval-aware result was 7 V·s', note: 'The two trapezoids contribute 1 V·s and 6 V·s.', outcome: 'pass', evidence: 'python benchmarks/time-series-integration/check.py', verification });
    saveProject();
    renderPicker();
    drawMap();
    renderBranch();
    prepareTask();
  }

  let autoFunction = '';
  function renderTask() {
    review.display('review');
    get('stage-guidance').textContent = stageGuidance[project.brief.stage];
    get('code-prompt').value = compass.codePrompt(project.brief);
    // Offer the function name from the brief (e.g. "integrate(rows") unless the researcher typed one.
    const named = /\b([A-Za-z_]\w*)\(/.exec(project.brief.plan)?.[1] ?? '';
    if (get('fc-func').value === autoFunction) get('fc-func').value = named;
    autoFunction = named;
    get('task-output').hidden = !promptPrepared;
    if (promptPrepared) get('task-prompt').value = compass.taskPrompt(project.brief);
  }

  function prepareTask() {
    const { title, question, plan, check, expected } = project.brief;
    if (!title || !question || !plan) {
      get('review-prompt-status').textContent = 'Add a project name, goal and code task to prepare a prompt.';
      return;
    }
    promptPrepared = true;
    renderTask();
    get('review-prompt-status').textContent = check && expected
      ? 'Your planned check and acceptance criteria are in the prompt.'
      : 'The prompt asks for help designing your check.';
  }

  const taskForm = get('task-form');
  taskForm.addEventListener('input', () => {
    const previousTitle = project.brief.title;
    for (const field of compass.FIELDS) project.brief[field] = get(`f-${field}`).value.trim();
    const root = project.map.nodes.find(node => !node.parent);
    root.title = project.brief.title || 'New project';
    saveProject();
    if (previousTitle !== project.brief.title) {
      renderPicker();
      drawMap();
    }
    if (promptPrepared) {
      if (project.brief.title && project.brief.question && project.brief.plan) prepareTask();
      else {
        promptPrepared = false;
        get('review-prompt-status').textContent = '';
        renderTask();
      }
    } else renderTask();
    get('task-copy-status').textContent = '';
    renderBranch();
  });
  taskForm.addEventListener('submit', event => {
    event.preventDefault();
    renderTask();
    get('task-status').textContent = project.brief.check
      ? 'Prompt ready. Your check is kept out of it on purpose: run it yourself when the code comes back (step 3).'
      : 'Prompt ready. Add an independent check for step 3: running one is what caught plausible wrong answers in our experiments.';
    get('code-prompt').focus();
    get('code-prompt').select();
  });
  get('run-review').addEventListener('click', () => review.run('review'));
  get('preview-task').addEventListener('click', () => {
    prepareTask();
    if (promptPrepared) get('task-prompt').focus();
  });
  get('new-project').addEventListener('click', () => {
    openProject(compass.createProject());
    saveProject();
    renderPicker();
    get('f-title').focus();
  });
  get('load-example').addEventListener('click', loadExample);
  get('delete-project').onclick = () => {
    if (!confirm('Delete this project and all its branches from this browser?')) return;
    if (!compass.removeProject(storage, workspace, project)) {
      get('project-status').textContent = 'Could not delete this version. Reload to see the latest saved project.';
      return;
    }
    openProject(workspace.projects[0] ?? compass.createProject());
    get('project-status').textContent = 'Project deleted.';
  };
  get('delete-branch').onclick = () => {
    if (!confirm('Delete the selected branch and all its descendants?')) return;
    if (compass.removeBranch(project)) {
      saveProject();
      drawMap();
      renderBranch();
    }
  };
  get('project-picker').addEventListener('change', event => {
    const selected = workspace.projects.find(item => item.id === event.target.value);
    if (selected) {
      openProject(selected);
      saveProject();
      if (selected.example) prepareTask();
    }
  });

  async function copyPrompt(field, statusId) {
    const status = get(statusId);
    try {
      await navigator.clipboard.writeText(field.value);
      status.textContent = 'Copied.';
    } catch {
      field.focus();
      field.select();
      status.textContent = 'Copy the selected text manually.';
    }
  }
  get('copy-task').addEventListener('click', () => copyPrompt(get('task-prompt'), 'task-copy-status'));
  get('copy-code').addEventListener('click', () => copyPrompt(get('code-prompt'), 'code-copy-status'));
  get('copy-reask').addEventListener('click', () => copyPrompt(get('reask-prompt'), 'reask-copy-status'));
  get('copy-fix').addEventListener('click', () => copyPrompt(get('fix-prompt'), 'fix-copy-status'));

  // Guide step 2: a local format check; a problem becomes a one-time re-ask prompt.
  get('run-format').addEventListener('click', () => {
    const raw = get('code-input').value;
    const inputs = get('fc-inputs').value.split(',');
    const problem = checks.formatCheck(checks.extractCode(raw), get('fc-func').value, inputs);
    get('reask-copy-status').textContent = '';
    get('reask-output').hidden = !problem;
    if (problem) {
      get('format-result').textContent = `Problem found: ${problem}`;
      get('reask-prompt').value = checks.reaskPrompt(raw, problem);
    } else {
      get('format-result').textContent = 'No format problem found. Next, run your own check and record the result (step 3).';
    }
  });
  get('code-input').addEventListener('input', () => {
    get('format-result').textContent = '';
    get('reask-output').hidden = true;
  });
  get('copy-branch').addEventListener('click', () => copyPrompt(get('branch-prompt'), 'branch-copy-status'));
  get('download-branch').addEventListener('click', () => {
    const content = new Blob([compass.handoff(project)], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(content);
    const link = document.createElement('a');
    const name = project.brief.title.replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '');
    link.href = url;
    link.download = `${name || 'research-compass'}-branch.md`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });

  const svg = get('map-svg');
  const mapBox = get('map-box');
  const svgNS = 'http://www.w3.org/2000/svg';
  function svgElement(name, attributes, text = '') {
    const element = document.createElementNS(svgNS, name);
    for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, value);
    if (text) element.textContent = text;
    return element;
  }

  function drawMap() {
    const { nodes, sel } = project.map;
    const root = nodes.find(node => !node.parent);
    const positions = new Map();
    let leaves = 0;
    let maxDepth = 0;
    function layout(node, depth) {
      maxDepth = Math.max(maxDepth, depth);
      const children = nodes.filter(item => item.parent === node.id);
      let row;
      if (children.length) {
        const rows = children.map(item => layout(item, depth + 1));
        row = (rows[0] + rows.at(-1)) / 2;
      } else {
        row = leaves++;
      }
      positions.set(node.id, { depth, row });
      return row;
    }
    layout(root, 0);
    const boxWidth = mapBox.clientWidth < 520 ? 154 : 184;
    const stepX = boxWidth + 38;
    const height = Math.max(134, leaves * 64 + 24);
    const width = Math.max(mapBox.clientWidth, 32 + maxDepth * stepX + boxWidth);
    const offsetX = (width - (maxDepth * stepX + boxWidth)) / 2;
    const offsetY = (height - ((leaves - 1) * 64 + 44)) / 2;
    const onPath = new Set(compass.selectedPath(project).map(node => node.id));
    const [first, last] = [[], []];
    for (const node of nodes) {
      if (!positions.has(node.id)) continue;
      const { depth, row } = positions.get(node.id);
      const x = offsetX + depth * stepX;
      const y = offsetY + row * 64;
      if (node.parent) {
        const parent = positions.get(node.parent);
        const px = x - stepX + boxWidth;
        const py = offsetY + parent.row * 64 + 22;
        const mid = (px + x) / 2;
        first.push(svgElement('path', {
          d: `M${px} ${py}C${mid} ${py} ${mid} ${y + 22} ${x} ${y + 22}`,
          class: onPath.has(node.id) ? 'map-edge current' : 'map-edge',
        }));
      }
      const group = svgElement('g', {
        class: 'node',
        tabindex: 0,
        role: 'button',
        'aria-pressed': node.id === sel,
        'aria-label': `${kindLabels[node.kind]}: ${node.title}`,
        'data-id': node.id,
      });
      const isResult = node.kind === 'result';
      group.append(
        svgElement('rect', { x, y, width: boxWidth, height: 44, rx: isResult ? 0 : 22, class: isResult ? 'result-node' : '' }),
        svgElement('text', { x: x + 12, y: y + 16, class: 'map-kind' }, compass.OUTCOMES[node.outcome] ?? kindLabels[node.kind]),
        svgElement('text', { x: x + 12, y: y + 34, class: 'map-title' }, node.title.length > 19 ? `${node.title.slice(0, 18)}…` : node.title),
      );
      last.push(group);
    }
    svg.setAttribute('width', width);
    svg.setAttribute('height', height);
    svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
    svg.replaceChildren(...first, ...last);
  }

  function selectBranch(id) {
    project.map.sel = id;
    saveProject();
    drawMap();
    renderBranch();
    svg.querySelector(`[data-id="${CSS.escape(id)}"]`)?.focus();
  }
  svg.addEventListener('click', event => {
    const node = event.target.closest('.node');
    if (node) selectBranch(node.dataset.id);
  });
  svg.addEventListener('keydown', event => {
    const node = event.target.closest('.node');
    if (node && (event.key === 'Enter' || event.key === ' ')) {
      event.preventDefault();
      selectBranch(node.dataset.id);
    }
  });
  new ResizeObserver(drawMap).observe(mapBox);

  function renderBranch() {
    review.display('steps');
    get('delete-branch').disabled = !compass.selectedPath(project).at(-1).parent;
    const selected = compass.selectedPath(project).at(-1);
    get('selected-title').textContent = selected.title;
    get('selected-note').textContent = [
      selected.note,
      selected.outcome && `Reported outcome: ${compass.OUTCOMES[selected.outcome]}`,
      selected.message && `Exact output: ${selected.message}`,
      selected.kind === 'result' && `Criteria at the time: ${selected.verification?.expected || 'Not recorded'}`,
      selected.evidence && `Evidence: ${selected.evidence}`,
    ].filter(Boolean).join('\n');
    get('branch-hint').textContent = compass.branchHint(project);
    const fix = compass.fixPrompt(project);
    const rounds = compass.failedRounds(project);
    get('fix-output').hidden = !fix;
    get('fix-prompt').value = fix;
    get('fix-copy-status').textContent = '';
    get('fix-note').textContent = !fix
      ? 'Select a failed result on the map. Its exact output becomes a fix prompt.'
      : rounds >= 3
        ? 'Two fixes have already failed on this branch. Stop and read the code yourself before asking again.'
        : rounds === 2
          ? 'One fix has failed. Paste this exact output; if the next fix fails too, read the code yourself.'
          : 'Paste the exact output, not a summary. Afterwards, re-run the format check and your check.';
    get('branch-prompt').value = compass.branchPrompt(project);
    get('branch-copy-status').textContent = '';
  }

  function updateEntryFields() {
    const isResult = get('entry-type').value === 'result';
    get('result-fields').hidden = !isResult;
    get('entry-outcome').required = isResult;
  }

  get('entry-type').addEventListener('change', updateEntryFields);
  get('entry-form').addEventListener('submit', event => {
    event.preventDefault();
    const kind = get('entry-type').value;
    const title = get('entry-title').value.trim();
    const note = get('entry-note').value.trim();
    if (!title || !note) {
      get('entry-status').textContent = 'Add a title and a note about this decision or result.';
      return;
    }
    const entry = { kind, title, note };
    if (kind === 'result') {
      entry.outcome = get('entry-outcome').value;
      entry.message = get('entry-message').value.trim();
      entry.evidence = get('entry-evidence').value.trim();
      entry.verification = compass.captureVerification(project.brief);
    }
    project.map.sel = addEntry(compass.selectedPath(project).at(-1).id, entry);
    saveProject();
    renderPicker();
    event.currentTarget.reset();
    updateEntryFields();
    drawMap();
    renderBranch();
    get('entry-status').textContent = 'Added to the selected branch.';
  });

  function readPreference(key, fallback) {
    try { return JSON.parse(storage.getItem(key)) ?? fallback; }
    catch { return fallback; }
  }

  function savePreference(key, value) {
    try { storage.setItem(key, JSON.stringify(value)); }
    catch { /* Playbook remains usable for the current session. */ }
  }

const PLAY=[
 {id:'explore',name:'Explore',items:[['Say it is throwaway','Label the notebook as exploration so no one cites it as a result.'],['Keep a running log','Note what you asked the AI and what surprised you.'],['Sanity-check one number','Compare one output with a value you can estimate by hand.'],['Commit anything you keep','Use git once something is worth returning to.']],prompt:'I am exploring an idea and this code may be thrown away. Write the simplest version that runs. After the code, list every assumption you made and one quick check I can do by hand to see whether the output is plausible.'},
 {id:'prototype',name:'Prototype',items:[['Write the spec first','Inputs, outputs, units and edge cases in a short README.'],['Tests before code','One known-answer test per function, written or reviewed by you.'],['Small steps','Ask for one function at a time and run tests after each.'],['Version control','Commit before each AI session so you can roll back.'],['Read what you keep','Do not keep code you cannot explain.']],prompt:'Here is the spec for one function: [paste spec]. First write pytest tests with known answers, including edge cases. Stop and wait for me to approve the tests before writing the function.'},
 {id:'paper',name:'Paper analysis',items:[['Pin the environment','Lock package versions and record the Python version.'],['Fix random seeds','Every stochastic step uses a recorded seed.'],['One command reruns','A script regenerates every figure and table from raw data.'],['Independent check','Validate against a published value, simulation or second method.'],['Archive code and data','Tag the release used in the paper and deposit it (for example on Zenodo).']],prompt:'Review this analysis code for reproducibility problems: unpinned dependencies, missing seeds, hard-coded paths, hidden notebook state, and silent failures. List each problem with the line and a fix, ordered by how much it could change the results.'},
 {id:'tool',name:'Community tool',items:[['Packaging','Installable with one command, with a license.'],['Continuous integration','Tests run automatically on every change.'],['Docs with examples','A quick start that a new student can follow.'],['Security review','No secrets in code; dependencies scanned; inputs validated.'],['Human code review','Someone other than the author and the AI reviews changes.']],prompt:'Act as a code reviewer for a scientific package other labs will install. Check security (secrets, unsafe input handling, risky dependencies), error messages, documentation gaps and test coverage. Report the top five issues with concrete fixes.'}];
  let playbookStage = readPreference('rc-tab', 'prototype');
  const ticks = readPreference('rc-ticks', {});

  function renderPlaybook() {
    const selected = PLAY.find(item => item.id === playbookStage) ?? PLAY[0];
    const buttons = PLAY.map(stage => {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = stage.name;
      button.setAttribute('aria-pressed', stage.id === selected.id);
      button.addEventListener('click', () => {
        playbookStage = stage.id;
        savePreference('rc-tab', playbookStage);
        renderPlaybook();
        get('tabs').children[PLAY.indexOf(stage)].focus();
      });
      return button;
    });
    get('tabs').replaceChildren(...buttons);
    const list = document.createElement('ul');
    list.className = 'check';
    selected.items.forEach(([title, description], index) => {
      const key = selected.id + index;
      const item = document.createElement('li');
      const label = document.createElement('label');
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.checked = Boolean(ticks[key]);
      input.addEventListener('change', () => {
        ticks[key] = input.checked;
        savePreference('rc-ticks', ticks);
      });
      const content = document.createElement('span');
      const name = document.createElement('b');
      name.textContent = `${title}. `;
      content.append(name, description);
      label.append(input, content);
      item.append(label);
      list.append(item);
    });
    const template = document.createElement('div');
    template.innerHTML = '<label for="playbook-prompt">Prompt template</label><textarea id="playbook-prompt" class="prompt-box" readonly></textarea><div class="row"><button type="button">Copy playbook prompt</button><span class="status" id="playbook-copy-status" role="status"></span></div>';
    const prompt = template.querySelector('textarea');
    prompt.value = selected.prompt;
    template.querySelector('button').onclick = () => copyPrompt(prompt, 'playbook-copy-status');
    get('stage-pane').replaceChildren(list, template);
  }

  for (const [label, question] of lensQuestions) {
    const item = document.createElement('li');
    const title = document.createElement('strong');
    title.textContent = label;
    item.append(title, document.createTextNode(` ${question}`));
    get('lens-list').append(item);
  }
  if (!workspace.projects.length && !workspace.initialized) {
    loadExample();
  } else {
    openProject(project);
    if (workspace.projects.includes(project)) saveProject();
    if (project.example) prepareTask();
  }
  renderPlaybook();
})();
