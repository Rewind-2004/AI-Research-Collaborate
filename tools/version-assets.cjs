/* Cache busting for GitHub Pages (which lets browsers keep files for 10 minutes): every local
   CSS/JS URL in index.html carries ?v=<hash of all those files>, so a new page never runs with an
   old stylesheet or script. Run `npm run version-assets` after changing any of them;
   tests/assets.test.cjs fails if you forget. */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const root = path.join(__dirname, '..');
const ASSET = /(href|src)="((?:engine\/)?[\w.-]+\.(?:css|js|svg))(?:\?v=\w+)?"/g;
const WORKER_FILES = ['engine/runner-worker.js', 'engine/harness.py'];

function assets(html) {
  return [...new Set([...html.matchAll(ASSET)].map(m => m[2]))].concat(WORKER_FILES).sort();
}
function version(html) {
  const hash = crypto.createHash('sha256');
  for (const file of assets(html)) {
    let text = fs.readFileSync(path.join(root, file), 'utf8');
    text = text.replace(/\?v=\w+/g, '?v=');   // the version itself is not part of the hash
    hash.update(file + '\0' + text + '\0');
  }
  return hash.digest('hex').slice(0, 10);
}
function apply() {
  const htmlPath = path.join(root, 'index.html');
  const html = fs.readFileSync(htmlPath, 'utf8');
  const v = version(html);
  fs.writeFileSync(htmlPath, html.replace(ASSET, (_, attr, file) => `${attr}="${file}?v=${v}"`));
  const runnerPath = path.join(root, 'engine', 'runner.js');
  const runner = fs.readFileSync(runnerPath, 'utf8');
  fs.writeFileSync(runnerPath, runner.replace(/engine\/runner-worker\.js(\?v=\w+)?'/, `engine/runner-worker.js?v=${v}'`));
  return v;
}
module.exports = { assets, version, ASSET };
if (require.main === module) console.log('asset version', apply());
