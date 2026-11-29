const test = require('node:test');
const assert = require('node:assert/strict');
const ai = require('../ai.js');
const compass = require('../workbench.js');
const config = { provider: 'custom', endpoint: 'https://lab.example/api/v1/', key: 'fixture-key', model: 'lab-model' };
const steps = { steps: [{ title: 'Repeat on a negative signal', rationale: 'The area check passed', check: 'Test signed inputs', outcomes: 'A sign error reverses the result', risk: 'Limited sample' }] };
const review = {
  lenses: ['validity','testing','repro','reliability','data','alternatives'].map(id => ({ id, status: 'watch', evidence: 'Only three points were supplied', check: 'Try a different interval' })),
  actions: ['Check units'], options: ['Library','Direct sum'].map(title => ({ title, assumptions: 'Known units', tradeoffs: 'Dependency or maintenance', requirements: 'Time vector', check: 'Compare to 7' })),
};
test('custom destinations accept base or complete URLs and reject unsafe key destinations', () => {
  for (const base of ['https://lab.example/api/v1/', 'https://lab.example/api/v1/chat/completions']) assert.equal(ai.endpoint('custom', base), 'https://lab.example/api/v1/chat/completions');
  assert.match(ai.endpoint('custom','http://127.0.0.1:8080'), /v1\/chat\/completions$/);
  for (const base of ['http://remote.example', 'https://user:pass@lab.example', 'https://lab.example?key=secret', 'nonsense']) assert.throws(() => ai.endpoint('custom',base));
});
for (const provider of ['openai','anthropic','custom']) {
  test(provider + ' uses its selected endpoint, auth and response protocol', async () => {
    let sent;
    const result = await ai.request({...config,provider}, 'steps', { observation: '7 V·s' }, { fetchImpl: async (url, options) => {
      sent = {url, ...options};
      const text = JSON.stringify(steps);
      return Response.json(provider === 'anthropic' ? {content:[{type:'text',text}]} : {choices:[{message:{content:text}}]});
    }});
    assert.equal(sent.url, {openai:'https://api.openai.com/v1/chat/completions',anthropic:'https://api.anthropic.com/v1/messages',custom:'https://lab.example/api/v1/chat/completions'}[provider]);
    assert.equal(sent.headers[provider === 'anthropic' ? 'x-api-key' : 'Authorization'], provider === 'anthropic' ? config.key : 'Bearer '+config.key);
    assert.match(sent.body,/7 V·s/); assert.doesNotMatch(sent.body,/fixture-key/);
    assert.equal(sent.redirect,'error'); assert.deepEqual(result,steps);
  });
}
test('review requires all six distinct lenses and usable alternative approaches', () => {
  assert.deepEqual(ai.parseReply(JSON.stringify(review),'review'), review);
  for (const bad of [null,{...review,options:[]},{...review,lenses:Array(6).fill(review.lenses[0])}]) {
    assert.throws(() => ai.parseReply(JSON.stringify(bad),'review'));
  }
});
test('second pass challenges the draft against the original context', async () => {
  await ai.request(config,'review',{ goal:'Original brief' }, { draft:review, fetchImpl: async (_,options) => {
    const { messages } = JSON.parse(options.body);
    assert.match(messages[0].content,/independently challenge/i);
    assert.equal(JSON.parse(messages[1].content).context.goal,'Original brief');
    assert.deepEqual(JSON.parse(messages[1].content).draft,review);
    return Response.json({choices:[{message:{content:JSON.stringify(review)}}]});
  }});
});
test('API errors show the status without echoing a provider body or key', async () => {
  await assert.rejects(ai.request(config,'steps',{}, { fetchImpl:async()=>new Response(config.key,{status:401}) }), error => /401/.test(error.message) && !error.message.includes(config.key));
});
test('removing one branch preserves its sibling and moves selection to its parent', () => {
  const p=compass.createProject(); const base=p.map.sel;
  p.map.nodes.push({id:'a',parent:base},{id:'child',parent:'a'},{id:'b',parent:base});
  p.map.sel='a'; assert.equal(compass.removeBranch(p),true);
  assert.deepEqual(p.map.nodes.map(n=>n.id),[base,'b']); assert.equal(p.map.sel,base);
  assert.equal(compass.removeBranch(p),false);
});
test('deleting the last imported project prevents legacy reimport and stale-tab saves', () => {
  const db=new Map([['rc-draft',JSON.stringify({title:'Legacy'})]]);
  const storage={get length(){return db.size},key:i=>[...db.keys()][i],getItem:k=>db.get(k)??null,setItem:(k,v)=>db.set(k,v)};
  const ws=compass.loadWorkspace(storage); compass.saveWorkspace(storage,ws);
  const stale=compass.loadWorkspace(storage);
  assert.ok(compass.removeProject(storage,ws,ws.projects[0]));
  assert.equal(compass.saveWorkspace(storage,stale),false);
  assert.deepEqual(compass.loadWorkspace(storage).projects,[]);
});
