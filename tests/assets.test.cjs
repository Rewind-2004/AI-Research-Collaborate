const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { version, ASSET } = require('../tools/version-assets.cjs');

test('every local CSS/JS URL carries the current content version (run npm run version-assets)', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  const expected = version(html);
  const found = [...html.matchAll(new RegExp(ASSET.source, 'g'))].map(m => m[0]);
  assert.ok(found.length >= 10);
  for (const tag of found) assert.ok(tag.endsWith(`?v=${expected}"`), `${tag} should end with ?v=${expected}`);
  const runner = fs.readFileSync(path.join(__dirname, '..', 'engine', 'runner.js'), 'utf8');
  assert.ok(runner.includes(`engine/runner-worker.js?v=${expected}'`), 'runner.js worker URL is stale');
});
