// aim-assist-v1: hooks the in-game aimbot + wallhack core (app/site/local/aim-assist.mjs)
// into OkAdunfX.js. Three small edits, all additive:
//   1. import the core next to the other local modules;
//   2. after the next-bot x-ray call (next-bot-xray-v1, left untouched so that patch
//      stays idempotent), call aimAssistTick with the frame's snapshot/camera/scene —
//      with wallhack on it widens the x-ray list to every alive bot, and it queues the
//      aimbot's smoothed mouse delta;
//   3. right after se.drainForTick() in the running tick, fold that delta into the
//      tick's mouseDx/mouseDy via aimAssistApply.
// Settings/UI live in app/aim-assist.js (Settings > Video > Stats, off by default).
//   node tools/patch-aim-assist.cjs        patches both copies of OkAdunfX.js (safe to run twice)
const fs = require('fs'), path = require('path');
const IMPORT_FROM = "import {attachPointerInput as __aimAttachPointerInput} from '/aim-ui/pointer-input.mjs';/* aim-real-input-v1 */";
const IMPORT_TO = IMPORT_FROM + "\nimport {aimAssistTick as __aimAssistTick,aimAssistApply as __aimAssistApply} from '/local/aim-assist.mjs';/* aim-assist-v1: in-game aimbot + wallhack, settings app/aim-assist.js */";
const XRAY_FROM = '$?.__aimXray?.(gs.nextBotXray&&t.botOrder?.current.nextId!=null?[t.botOrder.current.nextId]:null);';
const XRAY_TO = XRAY_FROM + '__aimAssistTick({snapshot:ce,camera:r.camera,seconds:Fe,phase:t.phase.current,renderer:$,scene:ut,nextIds:gs.nextBotXray&&t.botOrder?.current.nextId!=null?[t.botOrder.current.nextId]:null,head:Is,pose:Gn});/* aim-assist-v1: widens the x-ray list above to all bots when wallhack is on */';
const EDITS = {
  'OkAdunfX.js': [
    [IMPORT_FROM, IMPORT_TO],
    [XRAY_FROM, XRAY_TO],
    ['let je=se.drainForTick();', 'let je=se.drainForTick();__aimAssistApply(je);/* aim-assist-v1 */'],
  ],
};
function transform(name, s) {
  for (const [before, after] of EDITS[name]) {
    const patched = s.split(after).length - 1;
    if (patched === 1) continue;
    const matches = s.split(before).length - 1;
    if (patched || matches !== 1) throw new Error(`${name}: expected 1 match, got ${patched || matches}: ${before.slice(0, 70)}`);
    s = s.replace(before, () => after);
  }
  return s;
}
module.exports = { transform, EDITS };
if (require.main === module) for (const dir of ['app/site/next/js', 'app/site/_assets/r20261021-1/next/js']) for (const name of Object.keys(EDITS)) {
  // Normalize CRLF (Windows text=auto checkout) to LF: IMPORT_TO embeds a
  // literal \n, so unnormalized text would look unpatched and double-apply.
  const p = path.join(__dirname, '..', dir, name), s = fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n'), out = transform(name, s);
  if (out === s) { console.log('already patched', p); continue; }
  fs.writeFileSync(p, out); console.log('patched', p);
}
