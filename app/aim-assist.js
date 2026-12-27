// aim-assist-v1: Settings > Video > Stats rows for the in-game aimbot + wallhack
// (core logic in site/local/aim-assist.mjs, hooked into the game's own frame).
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
    const s = read(); s[id] = v;
    try { localStorage.setItem(KEY, JSON.stringify(s)); } catch {}
    try { window.__aimWorkerStorageEvent?.(KEY); } catch {}
    sync();
  };

  const css = document.createElement("style");
  css.textContent = `
.es-aimassist-chip{position:fixed;left:14px;bottom:14px;z-index:80;pointer-events:none;display:none;
  padding:6px 10px;border:1px solid rgba(255,255,255,.25);border-radius:6px;background:rgba(10,12,16,.72);
  color:#fff;font:700 11px Bahnschrift,"Segoe UI",sans-serif;letter-spacing:.08em}
.es-aimassist-chip.is-on{display:block}
.aim-assist-slider{display:flex;align-items:center;gap:12px}
.aim-assist-slider input[type=range]{width:180px;accent-color:#e8333a}
.aim-assist-slider b{min-width:52px;color:#fff;font:700 12px Bahnschrift,"Segoe UI",sans-serif}
.aim-assist-row.is-dim{opacity:.45;pointer-events:none}`;
  document.head.append(css);
  const chip = document.createElement("div");
  chip.className = "es-aimassist-chip";
  document.body.append(chip);

  const ROWS = [
    { id: "wallhack", kind: "seg", label: "Wallhack", hint: "Every bot through walls, not just the next one. Web 3D engine only", def: false, options: [[true, "On"], [false, "Off"]] },
    { id: "aimbot", kind: "seg", label: "Aimbot", hint: "Smoothly turns your view toward the nearest bot near your crosshair", def: false, options: [[true, "On"], [false, "Off"]] },
    { id: "smoothness", kind: "range", label: "Aimbot smoothing", hint: "Higher is slower and smoother, lower locks faster", def: 35, min: 0, max: 100, unit: "" },
    { id: "fov", kind: "range", label: "Aimbot FOV", hint: "Degrees around your crosshair where the aimbot can find a bot", def: 25, min: 3, max: 90, unit: "°" },
    { id: "activation", kind: "seg", label: "Aimbot activation", hint: "When the aimbot is allowed to turn your view", def: "always", options: [["always", "Always"], ["rmb", "Hold RMB"], ["shift", "Hold Shift"], ["alt", "Hold Alt"]] },
    { id: "target", kind: "seg", label: "Aimbot target point", hint: "Where on the bot the aimbot aims", def: "head", options: [["head", "Head"], ["body", "Body"]] },
  ];
  const AIMBOT_ROWS = new Set(["smoothness", "fov", "activation", "target"]);

  function buildRow(r, scope) {
    const row = document.createElement("div");
    row.className = "hall-field aim-assist-row" + (r.kind === "seg" ? " hall-choice" : "");
    row.dataset.setting = "aimAssist-" + r.id;
    if (r.kind === "seg") {
      row.innerHTML = '<span class="hall-field-text"><b></b><small></small></span><div class="hall-choice-options" role="radiogroup"></div>';
      row.querySelector("b").textContent = t(r.label);
      row.querySelector("small").textContent = t(r.hint);
      row.lastElementChild.setAttribute("aria-label", t(r.label));
      for (const [v, label] of r.options) {
        const b = document.createElement("button");
        b.type = "button"; b.role = "radio"; b.textContent = t(label);
        b.dataset.value = JSON.stringify(v);
        b.onclick = () => write(r.id, v);
        row.lastElementChild.append(b);
      }
    } else {
      row.innerHTML = `<span class="hall-field-text"><b></b><small></small></span><div class="aim-assist-slider"><input type="range" min="${r.min}" max="${r.max}" step="1"><b></b></div>`;
      row.querySelector("b").textContent = t(r.label);
      row.querySelector("small").textContent = t(r.hint);
      const [range, shown] = [row.querySelector("input[type=range]"), row.querySelector(".aim-assist-slider b")];
      range.setAttribute("aria-label", t(r.label));
      range.oninput = () => { write(r.id, Number(range.value)); };
      row._syncRange = () => {
        const v = Number(value(r.id, r.def));
        range.value = String(Number.isFinite(v) ? v : r.def);
        shown.textContent = range.value + r.unit;
      };
    }
    for (const el of [row, ...row.querySelectorAll("*")]) for (const a of scope) el.setAttribute(a, "");
    return row;
  }

  function sync() {
    const on = value("aimbot", false) === true, wh = value("wallhack", false) === true;
    chip.textContent = [wh ? t("WALLHACK") : "", on ? t("AIMBOT") : ""].filter(Boolean).join(" · ");
    chip.classList.toggle("is-on", wh || on);
    const anchor = document.querySelector('[data-setting="showPerformance"]');
    if (!anchor?.parentElement) return;
    const scope = [...anchor.attributes].filter((a) => a.name.startsWith("data-v-")).map((a) => a.name);
    if (!anchor.parentElement.querySelector(":scope > .aim-assist-row")) {
      let at = anchor;
      for (const r of ROWS) { const row = buildRow(r, scope); at.after(row); at = row; }
    }
    for (const row of anchor.parentElement.querySelectorAll(":scope > .aim-assist-row")) {
      const id = row.dataset.setting.slice("aimAssist-".length);
      const def = ROWS.find((r) => r.id === id)?.def;
      row.classList.toggle("is-dim", AIMBOT_ROWS.has(id) && !on);
      if (row._syncRange) row._syncRange();
      else {
        const cur = JSON.stringify(value(id, def));
        for (const b of row.querySelectorAll("button")) {
          const isOn = b.dataset.value === cur;
          b.classList.toggle("is-active", isOn);
          b.setAttribute("aria-checked", String(isOn));
        }
      }
    }
  }

  let queued = false;
  const later = () => { if (queued) return; queued = true; requestAnimationFrame(() => { queued = false; sync(); }); };
  if (window.__aimWatchPage) window.__aimWatchPage(later, { childList: true, subtree: true });
  setInterval(sync, 900); // the settings page mounts on demand; cheap while it is absent
  sync();
})();
