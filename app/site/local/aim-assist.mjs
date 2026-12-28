// aim-assist-v1: in-game aimbot + ESP/skeleton (mod menu in app/aim-assist.js,
// localStorage "es-aim-assist-v1"). Everything runs inside the game's own frame
// (main thread web engine and the worker engine alike): this module is imported
// by OkAdunfX.js next to the shooting-error hook, so it never touches another
// process, the OS mouse, or anything outside the round. The native
// (aimval-engine.exe) engine does not run this code, like the other web-only aids.
//
// ESP/skeleton draw THREE line objects into the game's own scene (depthTest off,
// so they show through walls): a box around each alive bot, and a billboard
// stick-figure skeleton (feet/head anchored, facing the camera — the snapshot
// carries no per-bot facing or bones). The next-bot x-ray call in OkAdunfX.js
// is left untouched (tools/patch-next-bot-xray.cjs stays idempotent).
//
// Aimbot turns the view the same way the player's mouse does: the tick computes the
// angular error to the chosen bot and leaves a mouse-count delta in `pending`;
// aimAssistApply (called in OkAdunfX.js right after se.drainForTick()) adds it to
// that tick's mouseDx/mouseDy, so sensitivity, ADS zoom and recoil all stay the
// game's own. Smoothness is a per-frame exponential factor, FOV gates the search.
const KEY = "es-aim-assist-v1";
const SENS_KEY = "al-sensitivity-v1"; // the game's own sensitivity (player-tools.js reads the same key)
const DEG_PER_SENS = 0.07; // BiMsX6Xn.js: yaw -= mouseDx * sensitivity * 0.07deg
const MAX_STEP_RAD = 0.15; // at most ~8.6deg of assisted turn per 60fps frame
const DEFAULTS = { esp: false, skeleton: false, aimbot: false, smoothness: 35, fov: 25, activation: "always", target: "head" };

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));

function readSettings() {
  try {
    const v = JSON.parse(globalThis.localStorage?.getItem(KEY) ?? "{}");
    if (!v || typeof v !== "object" || Array.isArray(v)) return { ...DEFAULTS };
    const smoothness = Number(v.smoothness), fov = Number(v.fov);
    return {
      // esp replaces the old wallhack toggle; migrate existing saves.
      esp: v.esp === true || (v.esp === undefined && v.wallhack === true),
      skeleton: v.skeleton === true,
      aimbot: v.aimbot === true,
      smoothness: Number.isFinite(smoothness) ? clamp(smoothness, 0, 100) : DEFAULTS.smoothness,
      fov: Number.isFinite(fov) ? clamp(fov, 3, 90) : DEFAULTS.fov,
      activation: ["always", "rmb", "shift", "alt"].includes(v.activation) ? v.activation : DEFAULTS.activation,
      target: v.target === "body" ? "body" : "head",
    };
  } catch { return { ...DEFAULTS }; }
}
function radPerCount() {
  const sens = parseFloat(globalThis.localStorage?.getItem(SENS_KEY) ?? "");
  const s = Number.isFinite(sens) && sens > 0 ? sens : 0.3;
  return s * DEG_PER_SENS * Math.PI / 180;
}

// Activation keys, tracked on the game's own document (real page or the worker DOM
// shim; both dispatch the round's key/mouse events there). Attached once, lazily.
const held = { rmb: false, shift: false, alt: false };
let listening = false;
function listenKeys() {
  if (listening) return;
  const doc = globalThis.document;
  if (!doc?.addEventListener) return;
  listening = true;
  const set = (e, on) => {
    if (e.code === "ShiftLeft" || e.code === "ShiftRight") held.shift = on;
    else if (e.code === "AltLeft" || e.code === "AltRight") held.alt = on;
  };
  doc.addEventListener("keydown", (e) => set(e, true));
  doc.addEventListener("keyup", (e) => set(e, false));
  doc.addEventListener("mousedown", (e) => { if (e.button === 2) held.rmb = true; });
  doc.addEventListener("mouseup", (e) => { if (e.button === 2) held.rmb = false; });
  doc.addEventListener("blur", () => { held.rmb = held.shift = held.alt = false; });
}
const active = (s) => s.activation === "always" || held[s.activation] === true;

const pending = { dx: 0, dy: 0 }; // mouse counts queued for the next physics tick
let targetId = null;
let lastSeconds = null;

function feetOf(actor) {
  const pos = actor.position, off = actor.offset ?? {};
  return { x: pos.x + (off.x ?? 0), y: pos.y + (off.y ?? 0), z: pos.z + (off.z ?? 0) };
}
function targetPoint(actor, s) {
  const scale = actor.scale > 0 ? actor.scale : 1;
  const f = feetOf(actor);
  const p = { x: f.x, y: f.y + 1.62 * scale, z: f.z };
  if (s.target === "body") p.y -= 0.5 * scale;
  return p;
}

// --- ESP / skeleton --------------------------------------------------------
// Pure geometry helpers (unit-tested without THREE). Box frame from feet+head;
// skeleton is a 16-joint billboard figure (head..feet) in the camera-right plane.
function boxFrame(feet, head, scale) {
  const top = head.y + 0.16 * scale;
  return { cx: feet.x, cy: (feet.y + top) / 2, cz: feet.z, w: 0.66 * scale, h: top - feet.y };
}
const SKELETON_EDGES = [[0, 1], [1, 2], [2, 3], [2, 4], [2, 5], [4, 6], [5, 7], [6, 8], [7, 9],
  [3, 10], [3, 11], [10, 12], [11, 13], [12, 14], [13, 15]];
function skeletonJoints(feet, height, right) {
  const H = height, f = feet;
  const at = (up, side) => [f.x + right.x * side * H, f.y + up * H, f.z + right.z * side * H];
  return [
    at(0.95, 0), at(0.86, 0), at(0.77, 0), at(0.50, 0),           // head neck chest pelvis
    at(0.815, -0.115), at(0.815, 0.115),                          // shoulders
    at(0.615, -0.155), at(0.615, 0.155),                          // elbows
    at(0.435, -0.135), at(0.435, 0.135),                          // hands
    at(0.48, -0.055), at(0.48, 0.055),                            // hips
    at(0.26, -0.065), at(0.26, 0.065),                            // knees
    at(0.015, -0.065), at(0.015, 0.065),                          // feet
  ];
}

const espByScene = new WeakMap(); // scene -> { objects: Map<id,{box,skel}>, boxGeo, boxMat, skelMat }
function espStateFor(scene, three) {
  let st = espByScene.get(scene);
  if (!st) {
    st = {
      objects: new Map(),
      boxGeo: new three.edges(new three.box(1, 1, 1)),
      boxMat: new three.mat({ color: 0xff4655, depthTest: false, transparent: true, opacity: 0.95 }),
      skelMat: new three.mat({ color: 0x35d0ff, depthTest: false, transparent: true, opacity: 0.95 }),
    };
    espByScene.set(scene, st);
  }
  return st;
}
function dropEsp(scene, st, id, rec) {
  if (rec.box) scene.remove?.(rec.box);
  if (rec.skel) { scene.remove?.(rec.skel); rec.skel.geometry?.dispose?.(); }
  st.objects.delete(id);
}
function clearEsp(scene) {
  const st = espByScene.get(scene);
  if (!st) return;
  for (const [id, rec] of [...st.objects]) dropEsp(scene, st, id, rec);
}

function updateEsp(ctx, s, actors) {
  const { scene, three } = ctx;
  if (!scene?.add || !three) { if (scene) clearEsp(scene); return; }
  const wantBox = s.esp === true, wantSkel = s.skeleton === true;
  const st = wantBox || wantSkel ? espStateFor(scene, three) : espByScene.get(scene);
  if (!st) return;
  const m = ctx.camera?.matrixWorld?.elements;
  const right = m && Number.isFinite(m[0] + m[1] + m[2]) ? { x: m[0], y: m[1], z: m[2] } : { x: 1, y: 0, z: 0 };
  const seen = new Set();
  for (const a of actors) {
    if (!a.alive) continue;
    seen.add(a.id);
    let rec = st.objects.get(a.id);
    if (!rec) st.objects.set(a.id, rec = {});
    const scale = a.scale > 0 ? a.scale : 1;
    const feet = feetOf(a);
    const head = targetPoint(a, { target: "head" });
    if (wantBox) {
      if (!rec.box) {
        rec.box = new three.lines(st.boxGeo, st.boxMat);
        rec.box.frustumCulled = false;
        rec.box.renderOrder = 999;
        scene.add(rec.box);
      }
      const bf = boxFrame(feet, head, scale);
      rec.box.position.set(bf.cx, bf.cy, bf.cz);
      rec.box.scale.set(bf.w, bf.h, bf.w);
    } else if (rec.box) { scene.remove?.(rec.box); rec.box = null; }
    if (wantSkel) {
      if (!rec.skel) {
        const g = new three.geo();
        g.setFromPoints(Array.from({ length: SKELETON_EDGES.length * 2 }, () => ({ x: 0, y: 0, z: 0 })));
        rec.skel = new three.lines(g, st.skelMat);
        rec.skel.frustumCulled = false;
        rec.skel.renderOrder = 999;
        scene.add(rec.skel);
      }
      const joints = skeletonJoints(feet, head.y + 0.16 * scale - feet.y, right);
      const attr = rec.skel.geometry.attributes.position;
      let k = 0;
      for (const [i, j] of SKELETON_EDGES) for (const p of [joints[i], joints[j]]) {
        attr.array[k++] = p[0]; attr.array[k++] = p[1]; attr.array[k++] = p[2];
      }
      attr.needsUpdate = true;
    } else if (rec.skel) { scene.remove?.(rec.skel); rec.skel.geometry?.dispose?.(); rec.skel = null; }
  }
  for (const [id, rec] of [...st.objects]) if (!seen.has(id)) dropEsp(scene, st, id, rec);
}

// One call per rendered frame, from the same spot that used to call __aimXray for
// the next bot only. ctx: { snapshot, camera, seconds, phase, scene, three } —
// three carries the game's own THREE line constructors (see OkAdunfX.js patch).
export function aimAssistTick(ctx) {
  pending.dx = 0; pending.dy = 0;
  listenKeys();
  if (!ctx?.snapshot) return;
  const s = readSettings();
  const actors = ctx.snapshot.actors ?? [];
  updateEsp(ctx, s, actors);

  if (!s.aimbot || ctx.phase !== "running") { targetId = null; lastSeconds = ctx.seconds ?? lastSeconds; return; }
  const player = ctx.snapshot.player;
  if (!player || !Number.isFinite(player.yaw + player.pitch)) { targetId = null; return; }
  if (typeof player.health === "number" && player.health <= 0) { targetId = null; return; }
  const seconds = ctx.seconds;
  if (player.blindUntil != null && seconds < player.blindUntil) { targetId = null; return; }
  if (player.nearsight === 1) { targetId = null; return; }
  if (!active(s)) { targetId = null; lastSeconds = seconds; return; }

  const m = ctx.camera?.matrixWorld?.elements;
  const eye = m && Number.isFinite(m[12] + m[13] + m[14])
    ? { x: m[12], y: m[13], z: m[14] }
    : { x: player.position.x, y: player.position.y + 1.62, z: player.position.z };
  const fovRad = s.fov * Math.PI / 180;

  let best = null, bestScore = Infinity;
  for (const a of actors) {
    if (!a.alive || a.visible === false) continue;
    const p = targetPoint(a, s);
    const dx = p.x - eye.x, dy = p.y - eye.y, dz = p.z - eye.z;
    const dist = Math.hypot(dx, dy, dz);
    if (!(dist > 0.5) || dist > 150) continue;
    const errYaw = wrap(Math.atan2(-dx, -dz) - player.yaw);
    const errPitch = Math.asin(clamp(dy / dist, -1, 1)) - player.pitch;
    const err = Math.hypot(errYaw, errPitch);
    const limit = a.id === targetId ? fovRad * 1.6 : fovRad; // hysteresis: keep a lock once held
    if (err > limit) continue;
    const score = a.id === targetId ? err * 0.7 : err;
    if (score < bestScore) { bestScore = score; best = { id: a.id, errYaw, errPitch, err }; }
  }
  if (!best) { targetId = null; lastSeconds = seconds; return; }
  targetId = best.id;

  // Frame-rate independent exponential approach: smoothness 0 snaps, 100 crawls.
  const dt = lastSeconds != null && Number.isFinite(seconds)
    ? clamp(seconds - lastSeconds, 1 / 240, 0.1)
    : 1 / 60;
  lastSeconds = seconds;
  if (best.err < 0.0005) return; // on target: nothing to add
  const k0 = 1 / (1 + s.smoothness * 0.35);
  const k = 1 - Math.pow(1 - k0, dt * 60);
  const maxStep = MAX_STEP_RAD * Math.max(dt * 60, 0.25);
  const turnYaw = clamp(best.errYaw * k, -maxStep, maxStep);
  const turnPitch = clamp(best.errPitch * k, -maxStep, maxStep);
  const rpc = radPerCount();
  // The sim applies yaw -= dx*rpc and pitch -= dy*rpc, hence the sign flip.
  pending.dx = -turnYaw / rpc;
  pending.dy = -turnPitch / rpc;
  if (!Number.isFinite(pending.dx + pending.dy)) { pending.dx = 0; pending.dy = 0; }
}

// Called in OkAdunfX.js right after se.drainForTick(): folds the queued delta into
// this tick's mouse input exactly once, then it is gone.
export function aimAssistApply(input) {
  if (!input || (!pending.dx && !pending.dy)) return;
  input.mouseDx += pending.dx;
  input.mouseDy += pending.dy;
  pending.dx = 0; pending.dy = 0;
}
export const __aimAssist = { readSettings, pending, held, feetOf, targetPoint, boxFrame, skeletonJoints, SKELETON_EDGES }; // for tests and debugging
