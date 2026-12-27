// aim-assist-v1: in-game aimbot + wallhack (all bots), settings in app/aim-assist.js
// (Settings > Video > Stats, localStorage "es-aim-assist-v1"). Everything runs inside
// the game's own frame (main thread web engine and the worker engine alike): this
// module is imported by OkAdunfX.js next to the shooting-error hook, so it never
// touches another process, the OS mouse, or anything outside the round. The native
// (aimval-engine.exe) engine does not run this code, like the other web-only aids.
//
// Wallhack reuses the game's own next-bot x-ray: OkAdunfX.js used to call
// renderer.__aimXray([nextId]) for the "next bot" aid; aimAssistTick receives that
// same list as ctx.nextIds and, when wallhack is on, widens it to every alive bot.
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
const DEFAULTS = { wallhack: false, aimbot: false, smoothness: 35, fov: 25, activation: "always", target: "head" };

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));

function readSettings() {
  try {
    const v = JSON.parse(globalThis.localStorage?.getItem(KEY) ?? "{}");
    if (!v || typeof v !== "object" || Array.isArray(v)) return { ...DEFAULTS };
    const smoothness = Number(v.smoothness), fov = Number(v.fov);
    return {
      wallhack: v.wallhack === true,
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
const templateMaps = new WeakMap();
function templatesOf(scene) {
  if (!scene?.actors) return null;
  let map = templateMaps.get(scene);
  if (!map) templateMaps.set(scene, map = new Map(scene.actors.map((a) => [a.id, a])));
  return map;
}

function targetPoint(actor, ctx, s) {
  const pos = actor.position, off = actor.offset ?? {};
  const scale = actor.scale > 0 ? actor.scale : 1;
  let p = null;
  const tpl = templatesOf(ctx.scene)?.get(actor.templateId);
  if (tpl && ctx.head) {
    try {
      const h = ctx.head(actor, tpl, ctx.pose ? ctx.pose(ctx.seconds, actor.id) : undefined);
      if (h && Number.isFinite(h.x + h.y + h.z)) p = { x: h.x, y: h.y, z: h.z };
    } catch {}
  }
  if (!p) p = { x: pos.x + (off.x ?? 0), y: pos.y + (off.y ?? 0) + 1.62 * scale, z: pos.z + (off.z ?? 0) };
  if (s.target === "body") p.y -= 0.5 * scale;
  return p;
}

// One call per rendered frame, from the same spot that used to call __aimXray for
// the next bot only. ctx: { snapshot, camera, seconds, phase, renderer, scene,
// nextIds, head, pose } — head/pose are the game's own Is/Gn, passed in by OkAdunfX.js.
export function aimAssistTick(ctx) {
  pending.dx = 0; pending.dy = 0;
  listenKeys();
  if (!ctx?.snapshot) return;
  const s = readSettings();
  const actors = ctx.snapshot.actors ?? [];

  // Wallhack: the game's own next-bot call just ran (OkAdunfX.js, untouched, so
  // tools/patch-next-bot-xray.cjs stays idempotent); when wallhack is on, widen
  // that list to every alive bot with a second call.
  if (s.wallhack && ctx.renderer) {
    const set = new Set(ctx.nextIds ?? []);
    for (const a of actors) if (a.alive) set.add(a.id);
    ctx.renderer.__aimXray?.([...set]);
  }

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
    const p = targetPoint(a, ctx, s);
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
export const __aimAssist = { readSettings, pending, held }; // for tests and debugging
