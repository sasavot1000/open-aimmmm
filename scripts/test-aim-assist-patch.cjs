// aim-assist-v1: both OkAdunfX.js copies carry the hooks, the patcher is idempotent,
// and the result still parses. (Core behaviour: test-aim-assist.cjs.)
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const { transform, EDITS } = require('../tools/patch-aim-assist.cjs');
const DIRS = ['app/site/next/js', 'app/site/_assets/r20261021-1/next/js'];
// .gitattributes is text=auto: Windows checkouts get CRLF, and the IMPORT_TO
// anchor embeds a literal \n — normalize so counts compare on LF text everywhere.
const read = (dir, name) => fs.readFileSync(path.join(__dirname, '..', dir, name), 'utf8').replace(/\r\n/g, '\n');
function unpatched(name, s) {
  for (const [a, b] of EDITS[name]) { assert.equal(s.split(b).length - 1, 1, `${name}: patched text missing: ${b.slice(0, 60)}`); s = s.replace(b, () => a); }
  return s;
}
for (const name of Object.keys(EDITS)) {
  test(`${name}: both copies carry the aim-assist hooks, re-running changes nothing`, () => {
    const s = read(DIRS[0], name);
    assert.equal(read(DIRS[1], name), s);
    assert.equal(transform(name, s), s);
    assert.equal(transform(name, unpatched(name, s)), s);
  });
  test(`${name}: the patched bundle still parses as a module`, t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-assist-patch-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const file = path.join(dir, name.replace(/\.js$/, '.mjs'));
    fs.writeFileSync(file, read(DIRS[0], name));
    const run = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
  });
}
test('the next-bot x-ray call itself is left byte-identical for patch-next-bot-xray', () => {
  const s = read(DIRS[0], 'OkAdunfX.js');
  assert.ok(s.includes('$?.__aimXray?.(gs.nextBotXray&&t.botOrder?.current.nextId!=null?[t.botOrder.current.nextId]:null);'),
    'original next-bot call must survive so tools/patch-next-bot-xray.cjs stays idempotent');
});
