// aim-assist-v1: the in-game core (app/site/local/aim-assist.mjs) driven with fake
// snapshots, the way OkAdunfX.js calls it. Settings live in the "es-aim-assist-v1"
// localStorage key; everything is off unless the player turned it on.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const CORE = path.join(__dirname, '../app/site/local/aim-assist.mjs');
const RPC = 0.3 * 0.07 * Math.PI / 180; // sensitivity 0.3 -> radians per mouse count
let seq = 0;

async function load(settings) {
  const store = new Map([['al-sensitivity-v1', '0.3']]);
  if (settings !== undefined) store.set('es-aim-assist-v1',
    typeof settings === 'string' ? settings : JSON.stringify(settings));
  const handlers = {};
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
  };
  globalThis.document = {
    addEventListener: (type, fn) => { (handlers[type] ??= []).push(fn); },
  };
  const fire = (type, event) => { for (const fn of handlers[type] ?? []) fn(event); };
  const core = await import(pathToFileURL(CORE).href + '?test=' + (++seq));
  return { core, store, fire };
}

function fakeThree() {
  class Mat { constructor(o) { this.o = o; } }
  class Geo {
    constructor() { this.attributes = {}; this.disposed = false; }
    setFromPoints(pts) { this.attributes.position = { array: new Float32Array(pts.length * 3), needsUpdate: false }; return this; }
    dispose() { this.disposed = true; }
  }
  class Lines {
    constructor(g, m) { this.geometry = g; this.material = m; this.position = { set() {} }; this.scale = { set() {} }; }
  }
  class Box { constructor(x, y, z) { this.x = x; this.y = y; this.z = z; } }
  class Edges { constructor(g) { this.g = g; } }
  return { mat: Mat, geo: Geo, lines: Lines, edges: Edges, box: Box };
}
function fakeScene() {
  return { actors: [{ id: 't1' }], added: [], removed: [],
    add(o) { this.added.push(o); }, remove(o) { this.removed.push(o); } };
}

function ctx(over = {}) {
  const actor = { id: 7, templateId: 't1', alive: true, visible: true,
    position: { x: 3, y: 0, z: -10 }, offset: { x: 0, y: 0, z: 0 }, scale: 1 };
  return {
    snapshot: {
      player: { position: { x: 0, y: 0, z: 0 }, yaw: 0, pitch: 0, health: 100 },
      actors: [actor, { ...actor, id: 8, alive: false }],
    },
    camera: { matrixWorld: { elements: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 1.62, 0, 1] } },
    seconds: 1, phase: 'running',
    scene: fakeScene(),
    three: fakeThree(),
    ...over,
  };
}

test('off by default: no ESP objects in the scene, no aim delta', async () => {
  const { core } = await load(undefined);
  const c = ctx();
  core.aimAssistTick(c);
  assert.deepEqual(c.scene.added, []);
  const je = { mouseDx: 5, mouseDy: -2 };
  core.aimAssistApply(je);
  assert.deepEqual(je, { mouseDx: 5, mouseDy: -2 });
});

test('ESP adds one box per alive bot, reuses it next tick, removes it when turned off', async () => {
  const { core, store } = await load({ esp: true });
  const c = ctx();
  c.snapshot.actors.push({ id: 9, templateId: 't1', alive: true, visible: true,
    position: { x: 0, y: 0, z: -5 }, offset: { x: 0, y: 0, z: 0 }, scale: 1 });
  core.aimAssistTick(c);
  assert.equal(c.scene.added.length, 2); // ids 7 and 9; dead id 8 excluded
  assert.ok(c.scene.added[0].material.o.depthTest === false); // through walls
  core.aimAssistTick(c);
  assert.equal(c.scene.added.length, 2); // reused, not duplicated
  store.set('es-aim-assist-v1', JSON.stringify({ esp: false }));
  core.aimAssistTick(c);
  assert.equal(c.scene.removed.length, 2);
});

test('skeleton adds a line figure per alive bot with joints above the feet', async () => {
  const { core } = await load({ skeleton: true });
  const c = ctx();
  core.aimAssistTick(c);
  assert.equal(c.scene.added.length, 1);
  const attr = c.scene.added[0].geometry.attributes.position;
  assert.equal(attr.array.length, core.__aimAssist.SKELETON_EDGES.length * 2 * 3);
  assert.ok([...attr.array].every(Number.isFinite));
  const ys = []; for (let i = 1; i < attr.array.length; i += 3) ys.push(attr.array[i]);
  assert.ok(Math.min(...ys) >= 0 && Math.max(...ys) > 1.5); // feet at 0, head near 1.7m
});

test('the old wallhack toggle migrates to ESP', async () => {
  const { core } = await load({ wallhack: true });
  assert.equal(core.__aimAssist.readSettings().esp, true);
  const c = ctx();
  core.aimAssistTick(c);
  assert.equal(c.scene.added.length, 1);
});

test('box and skeleton geometry are sane pure functions', async () => {
  const { core } = await load(undefined);
  const { boxFrame, skeletonJoints, SKELETON_EDGES } = core.__aimAssist;
  const feet = { x: 3, y: 0, z: -10 };
  const bf = boxFrame(feet, { x: 3, y: 1.62, z: -10 }, 1);
  assert.deepEqual([bf.cx, bf.cz, bf.w], [3, -10, 0.66]);
  assert.ok(Math.abs(bf.h - 1.78) < 1e-9 && Math.abs(bf.cy - 0.89) < 1e-9);
  const joints = skeletonJoints(feet, bf.h, { x: 1, y: 0, z: 0 });
  assert.equal(joints.length, 16);
  assert.ok(Math.abs(joints[0][1] - 0.95 * bf.h) < 1e-9); // head
  assert.ok(joints[8][0] < joints[6][0] < feet.x); // left hand/elbow left of centre
  assert.ok(joints[9][0] > feet.x); // right hand right of centre
  assert.equal(SKELETON_EDGES.length, 15);
});

test('aimbot turns toward the bot with the game sign convention, applied once', async () => {
  const { core } = await load({ aimbot: true, smoothness: 0, fov: 90 });
  const c = ctx();
  core.aimAssistTick(c);
  const je = { mouseDx: 0, mouseDy: 0 };
  core.aimAssistApply(je);
  // Bot is right of centre (yaw 0 faces -z): errYaw = atan2(-3, 10) < 0, the sim does
  // yaw -= dx*rpc, so dx must be positive; smoothness 0 clamps to the 0.15 rad step.
  assert.ok(je.mouseDx > 0, `expected positive dx, got ${je.mouseDx}`);
  assert.ok(Math.abs(je.mouseDx * RPC) <= 0.15 + 1e-9);
  const again = { mouseDx: 0, mouseDy: 0 };
  core.aimAssistApply(again);
  assert.deepEqual(again, { mouseDx: 0, mouseDy: 0 }); // consumed
});

test('smoothness converges on the target without overshoot', async () => {
  const { core } = await load({ aimbot: true, smoothness: 35, fov: 90 });
  const c = ctx();
  let yaw = 0, seconds = 0;
  for (let frame = 0; frame < 240; frame++) {
    c.snapshot.player.yaw = yaw;
    c.seconds = seconds;
    core.aimAssistTick(c);
    const je = { mouseDx: 0, mouseDy: 0 };
    core.aimAssistApply(je);
    yaw -= je.mouseDx * RPC;
    seconds += 1 / 60;
  }
  const target = Math.atan2(-3, 10);
  assert.ok(Math.abs(yaw - target) < 0.002, `yaw ${yaw} vs target ${target}`);
  assert.ok(yaw >= target - 0.01, 'must not swing far past the bot');
});

test('FOV gate: a bot behind the crosshair is left alone', async () => {
  const { core } = await load({ aimbot: true, smoothness: 0, fov: 10 });
  const c = ctx();
  c.snapshot.actors[0].position = { x: 0, y: 0, z: 10 };
  core.aimAssistTick(c);
  const je = { mouseDx: 0, mouseDy: 0 };
  core.aimAssistApply(je);
  assert.deepEqual(je, { mouseDx: 0, mouseDy: 0 });
});

test('hold-to-activate waits for its key (Shift and RMB)', async () => {
  const { core, fire } = await load({ aimbot: true, smoothness: 0, fov: 90, activation: 'shift' });
  const c = ctx();
  const drain = () => { const je = { mouseDx: 0, mouseDy: 0 }; core.aimAssistApply(je); return je; };
  core.aimAssistTick(c);
  assert.equal(drain().mouseDx, 0);
  fire('keydown', { code: 'ShiftLeft' });
  core.aimAssistTick(c);
  assert.ok(drain().mouseDx > 0);
  fire('keyup', { code: 'ShiftLeft' });
  core.aimAssistTick(c);
  assert.equal(drain().mouseDx, 0);
});

test('body target aims below the head; nothing aims outside a running round', async () => {
  const { core } = await load({ aimbot: true, smoothness: 0, fov: 90, target: 'body' });
  const c = ctx();
  c.snapshot.actors[0].position = { x: 0, y: 0, z: -10 }; // head level with the eye: head aim would not pitch
  const je = { mouseDx: 0, mouseDy: 0 };
  core.aimAssistTick(c);
  core.aimAssistApply(je);
  assert.ok(je.mouseDy > 0, `body aim should pitch down (dy>0), got ${je.mouseDy}`);

  const menu = ctx({ phase: 'menu' });
  core.aimAssistTick(menu);
  const menuJe = { mouseDx: 0, mouseDy: 0 };
  core.aimAssistApply(menuJe);
  assert.deepEqual(menuJe, { mouseDx: 0, mouseDy: 0 });
});

test('broken or wild settings fall back to clamped defaults', async () => {
  const broken = await load('{not json');
  assert.deepEqual(broken.core.__aimAssist.readSettings(),
    { esp: false, skeleton: false, aimbot: false, smoothness: 35, fov: 25, activation: 'always', target: 'head' });
  const wild = await load({ smoothness: 999, fov: 0, activation: 'nope', target: 'feet' });
  const s = wild.core.__aimAssist.readSettings();
  assert.equal(s.smoothness, 100);
  assert.equal(s.fov, 3);
  assert.equal(s.activation, 'always');
  assert.equal(s.target, 'head');
});
