// aim-assist-v1: mod-menu overlay for the in-game aimbot + ESP/skeleton
// (core logic in site/local/aim-assist.mjs, hooked into the game's own frame).
// A floating MOD button opens the panel; Insert (or F9) toggles it mid-round.
// Saved as localStorage "es-aim-assist-v1"; off by default, so nothing changes
// until the player turns it on. The threaded bridge forwards the save to the
// worker engine the same way the target colour does (__aimWorkerStorageEvent).
(() => {
  if (window.__aimAssist) return;
  window.__aimAssist = true;
  const KEY = "es-aim-assist-v1";
  const t = (s) => window.__aimLang?.t?.(s) ?? s;
  const read = () => {
    try {
      const v = JSON.parse(localStorage.getItem(KEY) ?? "{}");
      return v && typeof v === "object" && !Array.isArray(v) ? v : {};
    } catch { return {}; }
  };
  const value = (id, def) => { const s = read(); return id in s ? s[id] : def; };
  const write = (id, v) => {
    try { localStorage.setItem(KEY, JSON.stringify({ ...read(), [id]: v })); } catch {}
    try { window.__aimWorkerStorageEvent?.(KEY); } catch {}
    sync();
  };

  const css = document.createElement("style");
  css.textContent = `
.es-mod-btn{position:fixed;left:14px;bottom:14px;z-index:2147483000;cursor:pointer;user-select:none;
  padding:8px 14px;border:1px solid rgba(255,255,255,.28);border-radius:6px;background:rgba(10,12,16,.78);
  color:#fff;font:700 12px Bahnschrift,"Segoe UI",sans-serif;letter-spacing:.12em}
.es-mod-btn:hover{border-color:#ff4655}
.es-mod-btn.is-on{border-color:#ff4655;color:#ffb9be;box-shadow:0 0 10px rgba(255,70,85,.45)}
.es-mod-panel{position:fixed;left:14px;bottom:58px;z-index:2147483001;width:288px;max-width:calc(100vw - 28px);
  border:1px solid rgba(255,255,255,.22);border-radius:10px;background:rgba(12,15,20,.94);color:#ece8e1;
  font:13px "Segoe UI",sans-serif;box-shadow:0 14px 44px rgba(0,0,0,.55);overflow:hidden}
.es-mod-panel[hidden]{display:none}
.es-mod-head{display:flex;align-items:center;justify-content:space-between;padding:11px 14px;
  background:linear-gradient(90deg,rgba(255,70,85,.24),transparent);border-bottom:1px solid rgba(255,255,255,.14)}
.es-mod-head b{font:700 14px Bahnschrift,"Segoe UI",sans-serif;letter-spacing:.14em}
.es-mod-head small{color:#9db4c0;font-size:10.5px;letter-spacing:.06em}
.es-mod-body{padding:10px 14px 14px;display:flex;flex-direction:column;gap:12px}
.mm-row{display:flex;flex-direction:column;gap:5px}
.mm-row .mm-label{display:flex;justify-content:space-between;align-items:baseline}
.mm-row .mm-label b{font-size:12.5px;font-weight:600}
.mm-row .mm-label small{color:#8ea6b5;font-size:10.5px;text-align:right}
.mm-seg{display:flex;gap:6px;flex-wrap:wrap}
.mm-seg button{flex:1;padding:5px 7px;border:1px solid rgba(255,255,255,.2);border-radius:5px;background:rgba(255,255,255,.05);
  color:#cfe0ea;font:600 11.5px "Segoe UI",sans-serif;cursor:pointer}
.mm-seg button.is-active{background:#ff4655;border-color:#ff4655;color:#fff}
.mm-slider{display:flex;align-items:center;gap:10px}
.mm-slider input[type=range]{flex:1;accent-color:#ff4655}
.mm-slider b{min-width:44px;text-align:right;color:#fff;font:700 12px Bahnschrift,"Segoe UI",sans-serif}
.mm-row.is-dim{opacity:.42;pointer-events:none}`;
  document.head.append(css);

  const btn = document.createElement("button");
  btn.className = "es-mod-btn";
  btn.type = "button";
  btn.textContent = "MOD MENU";
  document.body.append(btn);

  const panel = document.createElement("section");
  panel.className = "es-mod-panel";
  panel.hidden = true;
  panel.setAttribute("aria-label", "Mod menu");
  panel.innerHTML = `<div class="es-mod-head"><b>MOD MENU</b><small>Insert</small></div><div class="es-mod-body"></div>`;
  document.body.append(panel);
  const body = panel.querySelector(".es-mod-body");

  const ROWS = [
    { id: "esp", kind: "seg", label: "ESP", hint: "Boxes around bots through walls", def: false, options: [[true, "On"], [false, "Off"]] },
    { id: "skeleton", kind: "seg", label: "Skeleton", hint: "Stick-figure skeleton through walls", def: false, options: [[true, "On"], [false, "Off"]] },
    { id: "aimbot", kind: "seg", label: "Aimbot", hint: "Turns your view toward the nearest bot", def: false, options: [[true, "On"], [false, "Off"]] },
    { id: "smoothness", kind: "range", label: "Aimbot smoothing", hint: "Higher = slower & smoother", def: 35, min: 0, max: 100, unit: "" },
    { id: "fov", kind: "range", label: "Aimbot FOV", hint: "Degrees around your crosshair", def: 25, min: 3, max: 90, unit: "°" },
    { id: "activation", kind: "seg", label: "Activation", hint: "When the aimbot may turn", def: "always", options: [["always", "Always"], ["rmb", "Hold RMB"], ["shift", "Hold Shift"], ["alt", "Hold Alt"]] },
    { id: "target", kind: "seg", label: "Target point", hint: "Where on the bot to aim", def: "head", options: [["head", "Head"], ["body", "Body"]] },
  ];
  const AIMBOT_ROWS = new Set(["smoothness", "fov", "activation", "target"]);
  const built = new Map();

  function buildRow(r) {
    const row = document.createElement("div");
    row.className = "mm-row";
    row.dataset.setting = "aimAssist-" + r.id;
    const label = document.createElement("div");
    label.className = "mm-label";
    label.innerHTML = "<b></b><small></small>";
    label.querySelector("b").textContent = t(r.label);
    label.querySelector("small").textContent = t(r.hint);
    row.append(label);
    if (r.kind === "seg") {
      const seg = document.createElement("div");
      seg.className = "mm-seg";
      seg.setAttribute("role", "radiogroup");
      seg.setAttribute("aria-label", t(r.label));
      for (const [v, text] of r.options) {
        const b = document.createElement("button");
        b.type = "button"; b.role = "radio"; b.textContent = t(text);
        b.dataset.value = JSON.stringify(v);
        b.onclick = () => write(r.id, v);
        seg.append(b);
      }
      row.append(seg);
      row._sync = (cur) => {
        for (const b of seg.querySelectorAll("button")) {
          const on = b.dataset.value === cur;
          b.classList.toggle("is-active", on);
          b.setAttribute("aria-checked", String(on));
        }
      };
    } else {
      const wrap = document.createElement("div");
      wrap.className = "mm-slider";
      const range = document.createElement("input");
      range.type = "range"; range.min = String(r.min); range.max = String(r.max); range.step = "1";
      range.setAttribute("aria-label", t(r.label));
      const shown = document.createElement("b");
      range.oninput = () => write(r.id, Number(range.value));
      wrap.append(range, shown);
      row.append(wrap);
      row._sync = () => {
        const v = Number(value(r.id, r.def));
        range.value = String(Number.isFinite(v) ? v : r.def);
        shown.textContent = range.value + r.unit;
      };
    }
    built.set(r.id, row);
    return row;
  }
  for (const r of ROWS) body.append(buildRow(r));

  function sync() {
    const anyOn = ["esp", "skeleton", "aimbot"].some((id) => value(id, false) === true)
      || (value("wallhack", false) === true && value("esp", undefined) === undefined);
    btn.classList.toggle("is-on", anyOn);
    const aimOn = value("aimbot", false) === true;
    for (const r of ROWS) {
      const row = built.get(r.id);
      row.classList.toggle("is-dim", AIMBOT_ROWS.has(r.id) && !aimOn);
      row._sync(JSON.stringify(value(r.id, r.def)));
    }
  }

  const toggle = () => { panel.hidden = !panel.hidden; if (!panel.hidden) sync(); };
  btn.onclick = toggle;
  document.addEventListener("keydown", (e) => {
    if (e.code === "Insert" || e.code === "F9") { e.preventDefault(); toggle(); }
  });
  sync();
})();
