// Scenario panel: pick a simulation, set its entry speed and knob, then watch the recorded run
// (side profile or overhead), an overview strip, a speed / integrity chart and the calculations.
// The run is simulated up front with the real stepWorld (sim-runner.mjs); playback is a replay of
// the recorded ticks, so the scrubber can go anywhere.
//
// Comparison runs share the scene, strip, chart and calculations with the installed build (the
// camera follows the installed build):
//   previous  the same rig with the catalogue's previous parts back in place (orange)
//   template  a template build picked in "Compare to", with its own parts and no overrides (purple)

import { SCENARIOS, SCENARIO_BY_ID } from './scenarios.mjs';
import { runScenario, causeLabel, DT } from './sim-runner.mjs';
import { fitCanvas, bodyPitch } from './rig-view.js';

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const rgba = (hex, a) => {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
};

const SURF_FILL = {
  PAVEMENT: '#3d4a63', START_FINISH: '#3d4a63', DIRT: '#8a5a24', DIRT_TRACK: '#9b6a30', MUD: '#5b3f25',
  ROCKS: '#6b6b6b', GRASS: '#3f6b35', OFFROAD: '#6d5a3a', WATER: '#1e4f7a', WALL: '#b91c1c', OUT_OF_BOUNDS: '#111',
  BOOST: '#7c3aed', PIT_STRIP: '#3d4a63',
};
const CAUSE_COL = {
  landing: '#38bdf8', wall: '#f43f5e', flank: '#f43f5e', boulder: '#f97316', bottomOut: '#e879f9', rough: '#facc15',
  scrape: '#a3e635', abrasion: '#d6a35c', drift: '#fbbf24', boost: '#60a5fa', engine: '#94a3b8', overweight: '#94a3b8',
};
const NOW = '#38bdf8';
const PREV = '#fb923c';
const TPL = '#c084fc';
const HUD_W = 236;
const FONT = (px, bold = false) => `${bold ? '700 ' : ''}${px}px system-ui, sans-serif`;

/** Line several runs' calculation rows up by section + label; a run without a row gets a dash. */
function mergeRows(lists) {
  const sections = [];
  const bySection = new Map();
  lists.forEach((rows, li) => {
    let sec = '';
    for (const r of rows) {
      if (r.section) {
        sec = r.section;
        continue;
      }
      let s = bySection.get(sec);
      if (!s) {
        s = { name: sec, rows: [], byLabel: new Map() };
        bySection.set(sec, s);
        sections.push(s);
      }
      let row = s.byLabel.get(r.label);
      if (!row) {
        row = { label: r.label, help: r.help, strong: false, cells: lists.map(() => null) };
        s.byLabel.set(r.label, row);
        s.rows.push(row);
      }
      row.cells[li] = r;
      row.help ||= r.help;
      row.strong ||= Boolean(r.strong);
    }
  });
  return sections;
}

export function initScenarioView({ els, state, mods, getColor, getRate, onFrame }) {
  const { select, knobs, blurb, scrub, time, play, restart, body, view, strip, chart, readout, compareSelect, compareKeys } = els;
  let scenario = SCENARIOS[0];
  const settings = {};
  let run = null; // installed parts
  let extras = []; // comparison runs: { key, title, name, color, run }
  let error = null;
  let scale = null;
  let idx = 0;
  let playing = true;
  let holdEnd = 0;
  let pending = null;
  let templateId = '';
  const tplCache = new Map();
  const stripBg = {};

  select.innerHTML = SCENARIOS.map((s) => `<option value="${s.id}">${esc(s.label)}</option>`).join('');
  select.addEventListener('change', () => setScenario(select.value));

  {
    const groups = new Map();
    for (const opt of state.baseOptions()) {
      if (!groups.has(opt.group)) groups.set(opt.group, []);
      groups.get(opt.group).push(opt);
    }
    compareSelect.innerHTML = '<option value="">— none —</option>' + [...groups]
      .map(([g, opts]) => `<optgroup label="${esc(g)}">${opts.map((o) => `<option value="${esc(o.id)}">${esc(o.label)}</option>`).join('')}</optgroup>`)
      .join('');
    compareSelect.addEventListener('change', () => {
      templateId = compareSelect.value;
      rerun();
    });
  }

  function settingsFor(sc) {
    if (!settings[sc.id]) settings[sc.id] = { entryMph: sc.entryMph ?? 0, knob: sc.knob ? sc.knob.value : null, choice: Object.fromEntries((sc.choices || []).map((c) => [c.key, c.value])) };
    return settings[sc.id];
  }

  function buildKnobs() {
    const s = settingsFor(scenario);
    const parts = [];
    for (const c of scenario.choices || []) {
      const opts = c.options.map((o) => `<option value="${esc(o.value)}"${o.value === s.choice[c.key] ? ' selected' : ''}>${esc(o.label)}</option>`).join('');
      parts.push(`<label class="knob">${esc(c.label)} <select data-c="${esc(c.key)}">${opts}</select></label>`);
    }
    if (scenario.entryEditable) {
      parts.push(`<label class="knob">Entry speed <input type="range" data-k="entryMph" min="${scenario.entryMin ?? 5}" max="120" step="1" value="${s.entryMph}"><b>${s.entryMph} mph</b></label>`);
    }
    if (scenario.knob) {
      const k = scenario.knob;
      parts.push(`<label class="knob">${esc(k.label)} <input type="range" data-k="knob" min="${k.min}" max="${k.max}" step="${k.step}" value="${s.knob}"><b>${esc(k.fmt(s.knob))}</b></label>`);
    }
    knobs.innerHTML = parts.join('');
    for (const list of knobs.querySelectorAll('select')) {
      list.addEventListener('change', () => {
        s.choice[list.dataset.c] = list.value;
        schedule();
      });
    }
    for (const input of knobs.querySelectorAll('input')) {
      input.addEventListener('input', () => {
        const key = input.dataset.k;
        s[key] = Number(input.value);
        input.nextElementSibling.textContent = key === 'entryMph' ? `${s[key]} mph` : scenario.knob.fmt(s[key]);
        schedule();
      });
    }
    blurb.textContent = scenario.blurb;
  }

  function setScenario(id) {
    scenario = SCENARIO_BY_ID[id] || SCENARIOS[0];
    select.value = scenario.id;
    buildKnobs();
    rerun();
  }

  function schedule() {
    clearTimeout(pending);
    pending = setTimeout(rerun, 120);
  }

  function simulate(build, { ghost = false, overrides = true } = {}) {
    const s = settingsFor(scenario);
    return runScenario(mods, scenario, {
      build,
      overrides: overrides && state.hasOverrides() ? { ...state.overrides } : null,
      entryMph: scenario.entryEditable ? s.entryMph : scenario.entryMph,
      knob: s.knob,
      choice: s.choice,
      ghost,
    });
  }

  /** The template run only depends on the scenario settings, so it is kept across build edits. */
  function templateRun() {
    const key = `${scenario.id}|${JSON.stringify(settingsFor(scenario))}|${templateId}`;
    if (!tplCache.has(key)) {
      if (tplCache.size > 40) tplCache.clear();
      tplCache.set(key, simulate(state.buildFor(templateId), { overrides: false }));
    }
    return tplCache.get(key);
  }

  function rerun() {
    try {
      run = simulate(state.build, { ghost: true });
      extras = [];
      if (state.hasPrevious()) {
        const names = state.previousParts().map((p) => mods.parts.PARTS_CATALOG[p.partId]?.name || p.partId);
        const added = [...state.optAdded].map((id) => mods.parts.PARTS_CATALOG[id]?.name || id);
        const bits = [];
        if (names.length) bits.push(`with ${names.join(', ')}`);
        if (added.length) bits.push(`without ${added.join(', ')}`);
        extras.push({ key: 'prev', title: 'PREVIOUS', name: 'Previous', label: `Previous parts: ${bits.join('; ')}`, color: PREV, run: simulate(state.previousBuild()) });
      }
      if (templateId) {
        const opt = state.baseOptions().find((o) => o.id === templateId);
        const name = opt ? opt.label.replace(/\s*\((LOW|STANDARD|HIGH)\)$/, '') : templateId;
        extras.push({ key: 'tpl', title: 'TEMPLATE', name, label: `Template: ${opt?.label || templateId}`, color: TPL, run: templateRun() });
      }
      error = null;
    } catch (err) {
      console.error(err);
      run = null;
      extras = [];
      error = err;
    }
    body.classList.toggle('compare', extras.length > 0);
    compareKeys.innerHTML = extras
      .map((e) => `<span style="color:${e.color}" title="${esc(e.label)}"><span class="swatch" style="background:${e.color}"></span>${esc(e.label)}</span>`)
      .join('');
    renderReadout();
    if (!run) return;
    scale = sharedScale();
    idx = 0;
    holdEnd = 0;
    scrub.max = String(Math.max(0, scale.ticks - 1));
  }

  /** Time, speed and strip extents covering every run, so they share one set of axes. */
  function sharedScale() {
    const mph = mods.config.SPEED_TO_MPH;
    let ticks = 1;
    let vMax = 10;
    let uMin = run.course.startU ?? 0;
    let uMax = run.course.length || 0;
    let vSpan = 30;
    for (const p of run.course.path || []) {
      uMin = Math.min(uMin, p.u);
      uMax = Math.max(uMax, p.u);
      vSpan = Math.max(vSpan, Math.abs(p.v));
    }
    for (const r of [run, ...extras.map((e) => e.run)]) {
      ticks = Math.max(ticks, r.frames.length);
      for (const f of r.frames) {
        vMax = Math.max(vMax, f.speed * mph);
        uMin = Math.min(uMin, f.u);
        uMax = Math.max(uMax, f.u);
        vSpan = Math.max(vSpan, Math.abs(f.v));
      }
      for (const f of r.ghost?.frames || []) vMax = Math.max(vMax, f.speed * mph);
    }
    return { ticks, tMax: ticks * DT, vMax: vMax * 1.1, strip: { uMin: uMin - 20, uMax: uMax + 20, vSpan: vSpan + 10 } };
  }

  function renderReadout() {
    readout.classList.toggle('compare', extras.length > 0);
    readout.style.setProperty('--cols', String(1 + extras.length));
    if (error) {
      readout.innerHTML = `<div class="crow warn"><span>Simulation failed</span><span>${esc(error.message)}</span></div>`;
      return;
    }
    const titled = (help) => (help ? ` title="${esc(help)}"` : '');
    if (!extras.length) {
      readout.innerHTML = run.rows
        .map((r) => {
          if (r.section) return `<div class="csec">${esc(r.section)}</div>`;
          const cls = ['crow', r.strong ? 'strong' : '', r.warn ? 'warn' : ''].join(' ');
          return `<div class="${cls}"${titled(r.help)}><span>${esc(r.label)}</span><span>${esc(r.value)}</span></div>`;
        })
        .join('');
      return;
    }
    const cols = [{ name: 'Installed', color: NOW }, ...extras];
    const head = `<div class="crow chead"><span></span>${cols.map((c) => `<span class="cv" style="color:${c.color}" title="${esc(c.label || c.name)}">${esc(c.name)}</span>`).join('')}</div>`;
    const sections = mergeRows([run.rows, ...extras.map((e) => e.run.rows)]);
    const html = [head];
    for (const s of sections) {
      if (s.name) html.push(`<div class="csec">${esc(s.name)}</div>`);
      for (const row of s.rows) {
        const main = row.cells[0]?.value ?? '—';
        const cells = row.cells.map((c, j) => {
          const v = c ? c.value : '—';
          const warn = c?.warn ? ' warn' : '';
          if (j === 0) return `<span class="cv main${warn}">${esc(v)}</span>`;
          const style = v !== main && !warn ? ` style="color:${cols[j].color}"` : '';
          return `<span class="cv${warn}"${style}>${esc(v)}</span>`;
        });
        html.push(`<div class="crow${row.strong ? ' strong' : ''}"${titled(row.help)}><span>${esc(row.label)}</span>${cells.join('')}</div>`);
      }
    }
    readout.innerHTML = html.join('');
  }

  play.addEventListener('click', () => {
    playing = !playing;
    if (playing && scale && idx >= scale.ticks - 1) idx = 0;
  });
  restart.addEventListener('click', () => {
    idx = 0;
    holdEnd = 0;
    playing = true;
  });
  scrub.addEventListener('input', () => {
    idx = Number(scrub.value);
    playing = false;
  });

  state.onChange((reason) => {
    if (reason === 'build' || reason === 'override') schedule();
  });

  let last = performance.now();
  let drawError = null;
  function loop(now) {
    try {
      tick(now);
    } catch (err) {
      if (String(err) !== String(drawError)) console.error(err);
      drawError = err;
      const { ctx, H } = fitCanvas(view);
      ctx.fillStyle = '#f43f5e';
      ctx.font = FONT(14, true);
      ctx.textAlign = 'left';
      ctx.fillText(`Playback error: ${err.message}`, 14, H - 14);
    }
    requestAnimationFrame(loop);
  }

  const frameAt = (r, i) => r.frames[Math.min(i, r.frames.length - 1)];

  function tick(now) {
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    if (!run || !scale) return;
    if (playing) {
      if (idx >= scale.ticks - 1) {
        holdEnd += dt;
        if (holdEnd > 1.5) {
          idx = 0;
          holdEnd = 0;
        }
      } else {
        idx = Math.min(scale.ticks - 1, idx + (dt / DT) * getRate());
      }
    }
    const i = Math.floor(idx);
    scrub.value = String(i);
    time.textContent = `${((i + 1) * DT).toFixed(2)} s`;
    play.textContent = playing ? 'Pause' : 'Play';
    const f = frameAt(run, i);
    const others = extras.map((e) => ({ ...e, f: frameAt(e.run, i) }));
    drawView(f, others, i);
    drawStrip(f, others, i);
    drawChart(i);
    onFrame(f, run.frames.slice(Math.max(0, i - 90), i + 1));
  }

  // --- main view ---------------------------------------------------------------------------
  function drawView(f, others, i) {
    const { ctx, W, H } = fitCanvas(view);
    ctx.clearRect(0, 0, W, H);
    if (scenario.topView) drawTop(ctx, W, H, f, others, i);
    else drawSideProfile(ctx, W, H, f, others, i);
    drawHud(ctx, run, f, 8, 8, NOW, 'INSTALLED');
    others.forEach((o, j) => drawHud(ctx, o.run, o.f, 8 + (HUD_W + 8) * (j + 1), 8, o.color, o.key === 'tpl' ? `TEMPLATE · ${o.name}` : o.title));
    drawPopups(ctx, W, f, others);
  }

  /** Trail for a run up to tick i (airborne in the run's colour, grounded faint). */
  function trail(ctx, r, i, X, Y, color, faint) {
    ctx.lineWidth = 2;
    const last = Math.min(i, r.frames.length - 1);
    for (let j = Math.max(1, last - 400); j <= last; j++) {
      const a = r.frames[j - 1];
      const b = r.frames[j];
      ctx.strokeStyle = b.air ? color : faint;
      ctx.beginPath();
      ctx.moveTo(X(a.u), Y(a.z + 2));
      ctx.lineTo(X(b.u), Y(b.z + 2));
      ctx.stroke();
    }
  }

  function landingMarks(ctx, r, f, X, Y, color, text) {
    for (const l of r.events.launches) {
      if (l.t > f.t || !l.predicted?.released) continue;
      const x = X(l.u + l.predicted.distance);
      const y = Y(l.predicted.landZ);
      ctx.strokeStyle = color;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(x - 6, y - 6);
      ctx.lineTo(x + 6, y + 6);
      ctx.moveTo(x + 6, y - 6);
      ctx.lineTo(x - 6, y + 6);
      ctx.stroke();
      ctx.fillStyle = color;
      ctx.font = FONT(12, true);
      ctx.textAlign = 'center';
      ctx.fillText(text, x, y + 22);
    }
  }

  function drawSideProfile(ctx, W, H, f, others, i) {
    const k = clamp(H / 46, 3, 7);
    const course = run.course;
    const u0 = f.u - (W / k) * 0.4;
    // Camera height: average body height over the nearby second, so flights stay in frame.
    let zs = 0;
    let n = 0;
    for (let j = Math.max(0, i - 40); j < Math.min(run.frames.length, i + 40); j++) { zs += run.frames[j].z; n++; }
    const camZ = zs / Math.max(1, n);
    const X = (u) => (u - u0) * k;
    const Y = (z) => H * 0.62 - (z - camZ) * k;

    ctx.lineWidth = 1;
    ctx.font = FONT(12);
    ctx.textAlign = 'center';
    for (let gu = Math.ceil(u0 / 50) * 50; gu < u0 + W / k; gu += 50) {
      ctx.strokeStyle = '#141d33';
      ctx.beginPath();
      ctx.moveTo(X(gu), 0);
      ctx.lineTo(X(gu), H);
      ctx.stroke();
      ctx.fillStyle = '#7d8fb3';
      ctx.fillText(`${gu} wu`, X(gu), H - 6);
    }

    const step = 3;
    for (let px = 0; px < W; px += step) {
      const u = u0 + px / k;
      const y = Y(course.height(u, f.v));
      ctx.fillStyle = SURF_FILL[course.surface(u, f.v)] || '#3d4a63';
      ctx.fillRect(px, y, step, H - y);
    }
    ctx.strokeStyle = '#cbd5e1';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    for (let px = 0; px <= W; px += 2) {
      const y = Y(course.height(u0 + px / k, f.v));
      if (px === 0) ctx.moveTo(px, y);
      else ctx.lineTo(px, y);
    }
    ctx.stroke();

    const hudRight = 8 + (HUD_W + 8) * (1 + others.length);
    for (const mk of course.markers || []) {
      const x = X(mk.u);
      if (x < -150 || x > W + 50) continue;
      ctx.save();
      ctx.strokeStyle = '#f5c542';
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(x, 20);
      ctx.lineTo(x, H);
      ctx.stroke();
      ctx.restore();
      ctx.fillStyle = '#f5c542';
      ctx.font = FONT(13, true);
      ctx.textAlign = 'left';
      ctx.fillText(mk.label, x + 4, x < hudRight ? 108 : 30); // keep clear of the HUD boxes
    }

    for (const o of others) trail(ctx, o.run, i, X, Y, o.color, rgba(o.color, 0.3));
    trail(ctx, run, i, X, Y, NOW, 'rgba(250, 204, 21, 0.35)');
    for (const o of others) landingMarks(ctx, o.run, o.f, X, Y, o.color, `${o.name.toLowerCase()} lands`);
    landingMarks(ctx, run, f, X, Y, '#7dd3fc', 'predicted landing');

    // Boulders: the installed run's, plus outlines where another run has moved them elsewhere.
    for (const b of f.boulders || []) {
      ctx.fillStyle = b.hit ? '#9c9186' : '#b8ab9c';
      ctx.beginPath();
      ctx.ellipse(X(b.u), Y(b.z + b.h * 0.45), b.r * k, b.h * 0.5 * k, 0, 0, Math.PI * 2);
      ctx.fill();
    }
    for (const o of others) {
      ctx.save();
      ctx.strokeStyle = o.color;
      ctx.setLineDash([4, 3]);
      ctx.lineWidth = 1.5;
      o.f.boulders?.forEach((b, j) => {
        const m = f.boulders?.[j];
        if (m && Math.abs(m.u - b.u) < 0.3 && Math.abs(m.v - b.v) < 0.3) return;
        ctx.beginPath();
        ctx.ellipse(X(b.u), Y(b.z + b.h * 0.45), b.r * k, b.h * 0.5 * k, 0, 0, Math.PI * 2);
        ctx.stroke();
      });
      ctx.restore();
    }

    if (run.ghost) {
      const g = frameAt(run.ghost, i);
      if (g) drawCar(ctx, X(g.u), Y, g, k, { color: '#94a3b8', tag: run.ghost.label, ghost: true }, pitchAt(run.ghost, i));
    }
    for (const o of others) drawCar(ctx, X(o.f.u), Y, o.f, k, { color: o.color, tag: o.name.toLowerCase() }, pitchAt(o.run, i));
    drawCar(ctx, X(f.u), Y, f, k, null, pitchAt(run, i));
  }

  function pitchAt(r, i) {
    return bodyPitch(r.frames, Math.min(i, r.frames.length - 1));
  }

  /** Side-view car. `as` = null for the installed build, else { color, tag, ghost }. */
  function drawCar(ctx, x, Y, f, k, as, pitch) {
    const L = 4.75;
    const bodyLift = 1.4;
    const wr = 1.7 * k;
    const droop = f.air ? 0.6 * k : 0;
    const bodyY = -(bodyLift + 2.6) * k - wr * 0.8;
    ctx.save();
    ctx.globalAlpha = as?.ghost ? 0.35 : as ? 0.85 : 1;
    ctx.translate(x, Y(f.z));
    ctx.rotate(-pitch);
    ctx.fillStyle = '#111';
    for (const s of [-L * 0.75, L * 0.75]) {
      ctx.beginPath();
      ctx.arc(s * k, -wr + droop, wr, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.fillStyle = !as ? getColor() : as.ghost ? as.color : rgba(as.color, 0.35);
    ctx.beginPath();
    ctx.roundRect(-L * k, bodyY, 2 * L * k, 2.4 * k, 4);
    ctx.fill();
    if (as && !as.ghost) {
      ctx.strokeStyle = as.color;
      ctx.lineWidth = 2;
      ctx.stroke();
    }
    ctx.fillStyle = as && !as.ghost ? rgba(as.color, 0.5) : 'rgba(160,210,255,0.6)';
    ctx.beginPath();
    ctx.roundRect(-L * 0.55 * k, -(bodyLift + 4.0) * k - wr * 0.8, L * k, 1.5 * k, 3);
    ctx.fill();
    if (!as?.ghost && f.boost) {
      ctx.fillStyle = '#7dd3fc';
      ctx.beginPath();
      ctx.moveTo(-L * k, -(bodyLift + 1.6) * k - wr * 0.8);
      ctx.lineTo(-L * k - 26 - 6 * (1 + Math.sin((f.t ?? 0) * 53)), -(bodyLift + 1.2) * k - wr * 0.8);
      ctx.lineTo(-L * k, -(bodyLift + 0.6) * k - wr * 0.8);
      ctx.fill();
    }
    ctx.restore();
    if (!as) return;
    ctx.fillStyle = as.ghost ? '#cbd5e1' : as.color;
    ctx.font = FONT(12, !as.ghost);
    ctx.textAlign = 'center';
    ctx.fillText(as.tag, x, Y(f.z) - 8 * k);
  }

  function topCar(ctx, X, Yv, f, k, as) {
    const L = 4.75 * k;
    const Wc = 2.5 * k;
    ctx.save();
    ctx.translate(X(f.u), Yv(f.v));
    ctx.rotate(f.heading);
    ctx.globalAlpha = as ? 0.85 : 1;
    ctx.fillStyle = as ? rgba(as.color, 0.35) : getColor();
    ctx.beginPath();
    ctx.roundRect(-L, -Wc, 2 * L, 2 * Wc, Math.min(5, Wc));
    ctx.fill();
    if (as) {
      ctx.strokeStyle = as.color;
      ctx.lineWidth = 2;
      ctx.stroke();
    }
    ctx.fillStyle = '#111';
    const tw = 1.25 * k;
    const th = 0.6 * k;
    for (const [sx, sy] of [[-L * 0.7, -Wc - th / 2], [L * 0.7, -Wc - th / 2], [-L * 0.7, Wc + th / 2], [L * 0.7, Wc + th / 2]]) {
      ctx.save();
      ctx.translate(sx, sy);
      if (sx > 0) ctx.rotate((f.steer || 0) * 0.5);
      ctx.fillRect(-tw, -th, 2 * tw, 2 * th);
      ctx.restore();
    }
    ctx.fillStyle = '#fff';
    ctx.fillRect(L - 1.25 * k, -0.6 * k, 1.25 * k, 1.2 * k);
    ctx.restore();
    const cx = X(f.u);
    const cy = Yv(f.v);
    const len = f.speed * 0.6;
    const col = as ? as.color : '#4ade80';
    ctx.strokeStyle = col;
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx + Math.cos(f.velDir) * len, cy + Math.sin(f.velDir) * len);
    ctx.stroke();
    let slip = f.velDir - f.heading;
    while (slip > Math.PI) slip -= Math.PI * 2;
    while (slip < -Math.PI) slip += Math.PI * 2;
    ctx.fillStyle = col;
    ctx.font = FONT(14, true);
    ctx.textAlign = 'left';
    const tag = as ? `${as.tag} · ` : '';
    ctx.fillText(`${tag}slip ${Math.abs((slip * 180) / Math.PI).toFixed(0)}°`, cx + Math.cos(f.velDir) * len + 6, cy + Math.sin(f.velDir) * len);
  }

  function drawTop(ctx, W, H, f, others, i) {
    const span = run.course.topSpan;
    const k = span ? Math.max(1, H / span) : clamp(H / 56, 3, 6);
    const X = (u) => W / 2 + (u - f.u) * k;
    const Yv = (v) => H / 2 + (v - f.v) * k;
    const cell = run.course.roadHalf ? 5 : 10;
    for (let py = 0; py < H; py += cell) {
      for (let px = 0; px < W; px += cell) {
        ctx.fillStyle = SURF_FILL[run.course.surface(f.u + (px + cell / 2 - W / 2) / k, f.v + (py + cell / 2 - H / 2) / k)] || '#3d4a63';
        ctx.fillRect(px, py, cell, cell);
      }
    }
    ctx.strokeStyle = 'rgba(255,255,255,0.12)';
    ctx.lineWidth = 1;
    for (let gu = Math.ceil((f.u - W / 2 / k) / 20) * 20; gu < f.u + W / 2 / k; gu += 20) {
      ctx.beginPath();
      ctx.moveTo(X(gu), 0);
      ctx.lineTo(X(gu), H);
      ctx.stroke();
    }
    for (let gv = Math.ceil((f.v - H / 2 / k) / 20) * 20; gv < f.v + H / 2 / k; gv += 20) {
      ctx.beginPath();
      ctx.moveTo(0, Yv(gv));
      ctx.lineTo(W, Yv(gv));
      ctx.stroke();
    }
    guideLine(ctx, X, Yv, 2);
    const marks = (r, drift, plain) => {
      ctx.lineWidth = 3;
      const last = Math.min(i, r.frames.length - 1);
      for (let j = Math.max(1, last - 600); j <= last; j++) {
        const a = r.frames[j - 1];
        const b = r.frames[j];
        ctx.strokeStyle = b.drift ? drift : plain;
        ctx.beginPath();
        ctx.moveTo(X(a.u), Yv(a.v));
        ctx.lineTo(X(b.u), Yv(b.v));
        ctx.stroke();
      }
    };
    if (run.ghost) marks(run.ghost, 'rgba(148,163,184,0.6)', 'rgba(148,163,184,0.25)');
    for (const o of others) marks(o.run, rgba(o.color, 0.75), rgba(o.color, 0.25));
    marks(run, 'rgba(56,189,248,0.85)', 'rgba(0,0,0,0.35)');
    if (run.ghost) topCar(ctx, X, Yv, frameAt(run.ghost, i), k, { color: '#94a3b8', tag: run.ghost.label });
    for (const o of others) topCar(ctx, X, Yv, o.f, k, { color: o.color, tag: o.name.toLowerCase() });
    topCar(ctx, X, Yv, f, k, null);
  }

  /** The line the scripted driver is told to follow, if the course has one. */
  function guideLine(ctx, X, Yv, width) {
    const pts = run.course.path;
    if (!pts || pts.length < 2) return;
    ctx.save();
    ctx.strokeStyle = 'rgba(255,255,255,0.7)';
    ctx.lineWidth = width;
    ctx.setLineDash([8, 6]);
    ctx.beginPath();
    pts.forEach((p, j) => (j ? ctx.lineTo(X(p.u), Yv(p.v)) : ctx.moveTo(X(p.u), Yv(p.v))));
    ctx.stroke();
    ctx.restore();
  }

  function drawHud(ctx, r, f, x0, y0, color, title) {
    const mph = mods.config.SPEED_TO_MPH;
    ctx.fillStyle = 'rgba(8, 12, 24, 0.8)';
    ctx.fillRect(x0, y0, HUD_W, 84);
    ctx.fillStyle = color;
    ctx.fillRect(x0, y0, 4, 84);
    // Title, cut to leave room for the state badges.
    const badges = [];
    if (f.air) badges.push(['AIR', '#38bdf8']);
    const cap = mods.physics.bottomOutCapacity(clamp(r.spec.liftFactor ?? 0.5, 0, 1.5));
    if (!f.air && Math.max(f.compF, f.compR) > cap) badges.push(['BOTTOM', '#e879f9']);
    if (f.boost) badges.push(['BOOST', '#60a5fa']);
    if (f.drift) badges.push(['DRIFT', '#fbbf24']);
    if (f.brake > 0) badges.push(['BRAKE', '#f43f5e']);
    if (f.exploded) badges.push(['WRECKED', '#f43f5e']);
    ctx.font = FONT(11, true);
    const badgeW = badges.reduce((w, [t]) => w + ctx.measureText(t).width + 14, 0);
    let text = title;
    const room = HUD_W - 20 - badgeW;
    while (text.length > 4 && ctx.measureText(text).width > room) text = text.slice(0, -2);
    if (text !== title) text = `${text.trimEnd()}…`;
    ctx.textAlign = 'left';
    ctx.fillText(text, x0 + 12, y0 + 14);
    ctx.fillStyle = '#eef4ff';
    ctx.font = FONT(22, true);
    ctx.fillText(`${(f.speed * mph).toFixed(0)} mph`, x0 + 12, y0 + 38);
    ctx.font = FONT(13);
    ctx.fillStyle = '#a9bbdc';
    ctx.fillText(`gear ${f.gear} · ${String(f.surface || '').toLowerCase()}`, x0 + 112, y0 + 36);
    ctx.fillStyle = '#1e293b';
    ctx.fillRect(x0 + 12, y0 + 46, HUD_W - 20, 6);
    ctx.fillStyle = f.rpm > 0.95 ? '#f43f5e' : '#fbbf24';
    ctx.fillRect(x0 + 12, y0 + 46, ((HUD_W - 20) * clamp(f.rpm, 0, 1.2)) / 1.2, 6);
    ctx.fillStyle = '#1e293b';
    ctx.fillRect(x0 + 12, y0 + 58, HUD_W - 20, 16);
    const integ = clamp(f.integ, 0, 100);
    ctx.fillStyle = integ > 50 ? '#4ade80' : integ > 20 ? '#facc15' : '#f43f5e';
    ctx.fillRect(x0 + 12, y0 + 58, ((HUD_W - 20) * integ) / 100, 16);
    ctx.fillStyle = '#0b1120';
    ctx.font = FONT(12, true);
    ctx.fillText(`integrity ${f.integ.toFixed(1)}`, x0 + 17, y0 + 70);
    let bx = x0 + HUD_W - 4;
    ctx.font = FONT(11, true);
    ctx.textAlign = 'right';
    for (const [t, col] of badges) {
      const w = ctx.measureText(t).width + 10;
      ctx.fillStyle = col;
      ctx.fillRect(bx - w, y0 + 3, w, 15);
      ctx.fillStyle = '#0b1120';
      ctx.fillText(t, bx - 5, y0 + 14);
      bx -= w + 4;
    }
  }

  function drawPopups(ctx, W, f, others) {
    let y = 24;
    const show = (r, fr, color, tag) => {
      // Merge continuous wear (many tiny events) into one line per cause over the last second.
      const recent = {};
      for (const d of r.events.damage) {
        if (d.t > fr.t || d.t < fr.t - 1.2) continue;
        recent[d.cause] = (recent[d.cause] || 0) + d.amount;
      }
      ctx.font = FONT(15, true);
      ctx.textAlign = 'right';
      for (const [cause, amount] of Object.entries(recent)) {
        if (amount < 0.05) continue;
        ctx.fillStyle = color || CAUSE_COL[cause] || '#f43f5e';
        ctx.fillText(`${tag}-${amount.toFixed(1)} ${causeLabel(cause).toLowerCase()}`, W - 14, y);
        y += 21;
      }
    };
    show(run, f, null, '');
    for (const o of others) show(o.run, o.f, o.color, `${o.name.toLowerCase()} `);
  }

  // --- overview strip ------------------------------------------------------------------------
  function drawStrip(f, others, i) {
    const { ctx, W, H } = fitCanvas(strip);
    ctx.clearRect(0, 0, W, H);
    const course = run.course;
    const { uMin, uMax, vSpan } = scale.strip;
    const X = (u) => ((u - uMin) / (uMax - uMin)) * W;
    const Yv = (v) => H / 2 + (v / vSpan) * (H / 2 - 4);
    const bgKey = `${W}x${H}|${uMin}|${uMax}|${vSpan}`;
    if (stripBg.course !== course || stripBg.key !== bgKey) {
      const c = document.createElement('canvas');
      c.width = Math.ceil(W);
      c.height = Math.ceil(H);
      const g = c.getContext('2d');
      const vOf = (py) => ((py - H / 2) / (H / 2 - 4)) * vSpan;
      for (let px = 0; px < W; px += 3) {
        const u = uMin + ((px + 1.5) / W) * (uMax - uMin);
        for (let py = 0; py < H; py += 3) {
          g.fillStyle = SURF_FILL[course.surface(u, vOf(py + 1.5))] || '#3d4a63';
          g.fillRect(px, py, 3, 3);
        }
      }
      Object.assign(stripBg, { course, key: bgKey, canvas: c });
    }
    ctx.drawImage(stripBg.canvas, 0, 0, W, H);
    for (const mk of course.markers || []) {
      ctx.fillStyle = '#f5c542';
      ctx.fillRect(X(mk.u), 0, 1, H);
    }
    guideLine(ctx, X, Yv, 1);
    for (const b of f.boulders || []) {
      ctx.fillStyle = '#d6cbbd';
      ctx.beginPath();
      ctx.arc(X(b.u), Yv(b.v), 4, 0, Math.PI * 2);
      ctx.fill();
    }
    const path = (r, fr, color, carColor) => {
      const last = Math.min(i, r.frames.length - 1);
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      for (let j = 0; j <= last; j += 2) {
        const x = X(r.frames[j].u);
        const y = Yv(r.frames[j].v);
        if (j === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
      ctx.save();
      ctx.translate(X(fr.u), Yv(fr.v));
      ctx.rotate(fr.heading);
      ctx.fillStyle = carColor;
      ctx.fillRect(-7, -4, 14, 8);
      ctx.restore();
    };
    for (const o of others) path(o.run, o.f, rgba(o.color, 0.8), o.color);
    path(run, f, 'rgba(250,204,21,0.8)', getColor());
  }

  // --- chart -----------------------------------------------------------------------------------
  function drawChart(i) {
    const { ctx, W, H } = fitCanvas(chart);
    ctx.clearRect(0, 0, W, H);
    const mph = mods.config.SPEED_TO_MPH;
    const { tMax, vMax } = scale;
    const ghost = run.ghost?.frames || [];
    const padL = 36;
    const padB = 18;
    const top = 24;
    const X = (t) => padL + (t / tMax) * (W - padL - 10);
    const Ys = (v) => H - padB - (v / vMax) * (H - padB - top);
    const Yi = (v) => H - padB - (clamp(v, 0, 100) / 100) * (H - padB - top);
    // Airborne: installed shaded full height, each comparison as a band along the top.
    ctx.fillStyle = 'rgba(56, 189, 248, 0.15)';
    for (const x of run.frames) if (x.air) ctx.fillRect(X(x.t - DT), top, Math.max(1, X(x.t) - X(x.t - DT)), H - padB - top);
    extras.forEach((e, j) => {
      ctx.fillStyle = rgba(e.color, 0.6);
      for (const x of e.run.frames) if (x.air) ctx.fillRect(X(x.t - DT), top + j * 5, Math.max(1, X(x.t) - X(x.t - DT)), 4);
    });
    ctx.strokeStyle = '#253659';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(padL, top);
    ctx.lineTo(padL, H - padB);
    ctx.lineTo(W - 10, H - padB);
    ctx.stroke();
    ctx.fillStyle = '#a9bbdc';
    ctx.font = FONT(12);
    ctx.textAlign = 'right';
    ctx.fillText(`${vMax.toFixed(0)}`, padL - 4, top + 6);
    ctx.fillText('0', padL - 4, H - padB);
    ctx.textAlign = 'center';
    const tStep = tMax > 20 ? 5 : tMax > 8 ? 2 : 1;
    for (let s = 0; s <= tMax; s += tStep) ctx.fillText(`${s}s`, X(s), H - 4);
    const line = (arr, get, Y, color, dash = []) => {
      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = 2;
      ctx.setLineDash(dash);
      ctx.beginPath();
      arr.forEach((x, j) => (j ? ctx.lineTo(X(x.t), Y(get(x))) : ctx.moveTo(X(x.t), Y(get(x)))));
      ctx.stroke();
      ctx.restore();
    };
    if (ghost.length) line(ghost, (x) => x.speed * mph, Ys, '#94a3b8', [2, 4]);
    for (const e of extras) {
      line(e.run.frames, (x) => x.speed * mph, Ys, e.color);
      line(e.run.frames, (x) => x.integ, Yi, e.color, [6, 4]);
    }
    line(run.frames, (x) => x.speed * mph, Ys, NOW);
    line(run.frames, (x) => x.integ, Yi, '#4ade80', [6, 4]);
    const ticks = (r, color, fromTop) => {
      for (const d of r.events.damage) {
        if (d.amount < 0.05) continue;
        const h = clamp(4 + Math.log2(1 + d.amount) * 6, 4, 34);
        ctx.fillStyle = color || CAUSE_COL[d.cause] || '#f43f5e';
        ctx.fillRect(X(d.t) - 1, fromTop ? top : H - padB - h, 2, h);
      }
    };
    ticks(run, null, false);
    for (const e of extras) ticks(e.run, e.color, true);
    const ct = frameAt(run, i).t;
    ctx.strokeStyle = '#f5c542';
    ctx.beginPath();
    ctx.moveTo(X(ct), top);
    ctx.lineTo(X(ct), H - padB);
    ctx.stroke();
    // Legend: solid = speed, dashed = integrity; blue / green = installed, other colours = comparisons.
    ctx.textAlign = 'left';
    ctx.font = FONT(12.5);
    const items = [
      ['speed', NOW, false],
      ['integrity', '#4ade80', true],
      ...extras.flatMap((e) => [[`${e.name}: speed`, e.color, false], [`${e.name}: integrity`, e.color, true]]),
      ...(ghost.length ? [[run.ghost.label, '#94a3b8', true]] : []),
      [extras.length ? 'damage (comparisons: from top)' : 'damage', '#f43f5e', false],
    ];
    let lx = padL + 4;
    for (const [text, col, dashed] of items) {
      ctx.save();
      ctx.strokeStyle = col;
      ctx.lineWidth = 2.5;
      ctx.setLineDash(dashed ? [4, 3] : []);
      ctx.beginPath();
      ctx.moveTo(lx, 12);
      ctx.lineTo(lx + 16, 12);
      ctx.stroke();
      ctx.restore();
      ctx.fillStyle = '#dbe5f7';
      ctx.fillText(text, lx + 20, 16);
      lx += ctx.measureText(text).width + 34;
    }
  }

  setScenario(SCENARIOS[0].id);
  requestAnimationFrame(loop);
  return { rerun, setScenario };
}
