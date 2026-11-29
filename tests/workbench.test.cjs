const assert = require('node:assert/strict');
const test = require('node:test');

const compass = require('../workbench.js');

function storage(entries = {}) {
  const values = new Map(Object.entries(entries));
  return {
    get length() { return values.size; },
    key: index => Array.from(values.keys())[index] ?? null,
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
  };
}

test('a deleted project and a failed storage write have different save results', () => {
  const backing = storage();
  const project = compass.createProject();
  const workspace = { activeId: project.id, projects: [project] };
  assert.equal(compass.saveWorkspaceResult(backing, workspace), 'saved');
  const otherTab = compass.loadWorkspace(backing);
  assert.ok(compass.removeProject(backing, otherTab, otherTab.projects[0]));
  assert.equal(compass.saveWorkspaceResult(backing, workspace), 'deleted');
  assert.deepEqual(compass.loadWorkspace(backing).projects, []);

  const blocked = storage();
  blocked.setItem = () => { throw new Error('Storage is full'); };
  assert.equal(compass.saveWorkspaceResult(blocked, workspace), 'unavailable');
});

test('a short task with no expected answer asks for a check before implementation', () => {
  const brief = { title: '积分', question: '检查面积', plan: '不等距测量', check: '', expected: '', stage: 'explore' };
  const prompt = compass.taskPrompt(brief);
  assert.match(prompt, /不等距测量/);
  assert.match(prompt, /propose an independently checkable test/i);
  assert.match(prompt, /wait for.*approval/i);
});

test('a known answer travels with the task and is distinguished from an observed result', () => {
  const brief = { title: 'Sensor area', check: 'Hand-calculated trapezoids', expected: '7 V·s ± 1e-9', stage: 'paper' };
  const prompt = compass.taskPrompt(brief);
  assert.match(prompt, /Hand-calculated trapezoids/);
  assert.match(prompt, /7 V·s ± 1e-9/);
  assert.match(prompt, /Paper analysis/);
  assert.match(prompt, /planned acceptance criteria/i);
});

test('loaded project drafts and mismatched legacy map histories remain accessible independently', () => {
  const backing = storage({
    'rc-draft': JSON.stringify({ title: 'Unfinished draft', question: 'Does it fit?' }),
    'rc-map': JSON.stringify({ nodes: [
      { id: 'n0', parent: null, title: 'Prior project', kind: 'project', note: 'Paper analysis' },
      { id: 'n1', parent: 'n0', title: 'Run outcome', kind: 'result', note: 'Three misses' },
    ], sel: 'n1' }),
  });
  const workspace = compass.loadWorkspace(backing);
  assert.equal(workspace.projects.length, 2);
  assert.equal(workspace.projects.find(project => project.id === workspace.activeId).brief.title, 'Unfinished draft');
  const history = workspace.projects.find(project => project.brief.title === 'Prior project');
  assert.equal(compass.selectedPath(history).at(-1).note, 'Three misses');
  assert.ok(backing.getItem('rc-map'));
});

test('matching legacy titles retain the saved brief and result in one project', () => {
  const workspace = compass.loadWorkspace(storage({
    'rc-draft': JSON.stringify({ title: 'Trial', plan: 'Filter data' }),
    'rc-map': JSON.stringify({ nodes: [
      { id: 'n0', parent: null, title: 'Trial', kind: 'project' },
      { id: 'n1', parent: 'n0', title: 'Run', kind: 'result', note: 'Observed 7' },
    ], sel: 'n1' }),
  }));
  assert.equal(workspace.projects.length, 1);
  assert.equal(workspace.projects[0].brief.plan, 'Filter data');
  assert.equal(compass.selectedPath(workspace.projects[0]).at(-1).note, 'Observed 7');
});

test('branch guidance and export use only the selected branch, even after reload', () => {
  const project = compass.createProject({ title: 'Sensor area', question: 'Estimate the signal', plan: 'Integrate voltage', check: 'Hand integration', expected: '7 V·s' });
  const parent = project.map.sel;
  for (const [result, note, evidence] of [['pass', 'Observed seven', 'lab/approved.csv'], ['fail', 'Observed four', 'lab/failed.csv']]) {
    project.map.nodes.push({ id: result, parent, kind: 'result', title: `Run ${result}`, note, outcome: result, evidence, verification: compass.captureVerification(project.brief) });
  }
  project.map.sel = 'fail';
  const backing = storage();
  compass.saveWorkspace(backing, { activeId: project.id, projects: [project] });
  const workspace = compass.loadWorkspace(backing);
  const reloaded = workspace.projects.find(entry => entry.id === workspace.activeId);
  const failure = compass.branchPrompt(reloaded);
  assert.match(failure, /Observed four/);
  assert.match(failure, /lab\/failed\.csv/);
  assert.match(compass.branchHint(reloaded), /diagnos/i);
  assert.doesNotMatch(failure, /Observed seven|lab\/approved/);
  assert.doesNotMatch(compass.handoff(reloaded), /Observed seven|lab\/approved/);
  assert.match(compass.handoff(reloaded), /Estimate the signal[\s\S]+Observed four[\s\S]+lab\/failed\.csv/);
  reloaded.map.sel = 'pass';
  assert.match(compass.branchHint(reloaded), /independent|broader/i);
  assert.doesNotMatch(compass.branchPrompt(reloaded), /Observed four|lab\/failed/);
});

test('changing the task criteria cannot turn a previous pass into current evidence', () => {
  const project = compass.createProject({ title: 'Integration', plan: 'Run three samples', check: 'Hand integration', expected: '7 V·s' });
  project.map.nodes.push({
    id: 'run', parent: project.map.sel, kind: 'result', title: 'First run', note: 'Observed 7', outcome: 'pass',
    verification: { question: '', plan: 'Run three samples', check: 'Hand integration', expected: '7 V·s' },
  });
  project.map.sel = 'run';
  project.brief.expected = '11 V·s';
  assert.match(compass.branchHint(project), /earlier task or check/i);
  assert.match(compass.branchPrompt(project), /11 V·s[\s\S]+7 V·s/);
  assert.match(compass.handoff(project), /11 V·s[\s\S]+Criteria at the time: 7 V·s/);
});

test('a stale tab creating another project preserves independent work', () => {
  const backing = storage();
  const first = compass.loadWorkspace(backing);
  const second = compass.loadWorkspace(backing);
  for (const [workspace, title] of [[first, 'First tab'], [second, 'Second tab']]) {
    const project = compass.createProject({ title });
    workspace.projects.push(project);
    workspace.activeId = project.id;
    compass.saveWorkspace(backing, workspace);
  }
  assert.deepEqual(compass.loadWorkspace(backing).projects.map(item => item.brief.title).sort(), ['First tab', 'Second tab']);
});

test('a conflicting same-project edit is retained as a separate copy', () => {
  const backing = storage();
  const seed = compass.createProject({ title: 'Trial' });
  compass.saveWorkspace(backing, { activeId: seed.id, projects: [seed] });
  const first = compass.loadWorkspace(backing);
  const second = compass.loadWorkspace(backing);
  first.projects[0].brief.check = 'Check in the first tab';
  second.projects[0].brief.check = 'Check in the second tab';
  compass.saveWorkspace(backing, first);
  compass.saveWorkspace(backing, second);
  const saved = compass.loadWorkspace(backing);
  assert.equal(saved.projects.find(item => item.id === seed.id).brief.check, 'Check in the first tab');
  assert.equal(saved.projects.find(item => item.conflictCopy).brief.check, 'Check in the second tab');
});
