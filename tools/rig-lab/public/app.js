// Rig Lab entry point: loads the shared game modules (the same files the game and server run),
// then wires the top bar, parts catalogue, rig views, parameter readout and scenario player.

import * as config from '/shared/config.js';
import * as parts from '/shared/parts-data.js';
import * as physics from '/shared/physics.js';
import * as worldStep from '/shared/sim/world-step.js';
import * as trackData from '/shared/track-data.js';
import * as pg from '/shared/dev/proving-ground.js';
import * as route from '/shared/sim/route-model.js';
import * as readout from '/shared/build-readout.js';
import * as templates from '/shared/vehicle-templates.js';

import { BuildState } from './build-state.mjs';
import { initCatalogue } from './catalogue.js';
import { RigView } from './rig-view.js';
import { initParamsPanel } from './params-panel.js';
import { initScenarioView } from './scenario-view.js';

const mods = { config, parts, physics, worldStep, trackData, pg, route, readout, templates };
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

const state = new BuildState(mods);

// --- toast -------------------------------------------------------------------------------------
let toastTimer = null;
function toast(message, bad = false) {
  if (!message) return;
  const el = $('toast');
  el.textContent = message;
  el.classList.toggle('bad', bad);
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), bad ? 3200 : 1800);
}

// --- top bar -----------------------------------------------------------------------------------
const baseSelect = $('base-select');
{
  const groups = new Map();
  for (const opt of state.baseOptions()) {
    if (!groups.has(opt.group)) groups.set(opt.group, []);
    groups.get(opt.group).push(opt);
  }
  baseSelect.innerHTML = [...groups]
    .map(([g, opts]) => `<optgroup label="${esc(g)}">${opts.map((o) => `<option value="${esc(o.id)}">${esc(o.label)}</option>`).join('')}</optgroup>`)
    .join('');
  baseSelect.value = state.baseId;
  baseSelect.addEventListener('change', () => state.loadBase(baseSelect.value));
}

const chassisSelect = $('chassis-select');
chassisSelect.innerHTML = parts.CHASSIS_LIST.map((c) => `<option value="${c.id}" title="${esc(c.examples || '')}">${esc(c.name)}</option>`).join('');
chassisSelect.addEventListener('change', () => state.setChassis(chassisSelect.value));

const chassisQuality = $('chassis-quality');
chassisQuality.innerHTML = parts.QUALITY_LIST.map((q) => `<option value="${q.id}">${esc(q.name || q.id)}</option>`).join('');
chassisQuality.addEventListener('change', () => state.setChassisQuality(chassisQuality.value));

const installSeg = $('install-quality');
for (const b of installSeg.querySelectorAll('button')) b.addEventListener('click', () => state.setInstallQuality(b.dataset.q));

$('reset-build').addEventListener('click', () => {
  state.loadBase(state.baseId);
  toast('Build reset to the base');
});

function syncTopBar() {
  baseSelect.value = state.baseId;
  chassisSelect.value = state.build.chassisId;
  chassisQuality.value = state.build.chassisQuality || 'STANDARD';
  for (const b of installSeg.querySelectorAll('button')) b.classList.toggle('on', b.dataset.q === state.installQuality);
  const chassis = parts.CHASSIS_CATALOG[state.build.chassisId];
  $('rig-title').textContent = `Rig · ${chassis?.name || state.build.chassisId} (${state.build.chassisQuality})`;
}

// --- sidebar tabs ------------------------------------------------------------------------------
const tabs = [...document.querySelectorAll('.tab')];
function showTab(name) {
  for (const t of tabs) t.classList.toggle('on', t.dataset.tab === name);
  for (const b of document.querySelectorAll('.tab-body')) b.classList.toggle('hidden', b.dataset.tab !== name);
  $('tooltip').classList.add('hidden');
}
for (const t of tabs) t.addEventListener('click', () => showTab(t.dataset.tab));

// --- rig views ---------------------------------------------------------------------------------
const rigView = new RigView({ side: $('side-view'), top: $('top-view'), mods });

const surfSeg = $('view-surface');
function setSurface(s) {
  rigView.setSurface(s);
  for (const b of surfSeg.querySelectorAll('button')) b.classList.toggle('on', b.dataset.s === s);
}
for (const b of surfSeg.querySelectorAll('button')) b.addEventListener('click', () => setSurface(b.dataset.s));
setSurface('PAVEMENT');

// Sim speed: a log2 slider (0.05x to 4x) shared by scenario playback and the rig views' animation.
const simRate = $('scen-rate');
const SIM_RATE_MARKS = [0.1, 0.25, 0.5, 1, 2, 4];
let simRateValue = 1;
function syncSimRate() {
  let r = 2 ** Number(simRate.value);
  const mark = SIM_RATE_MARKS.find((v) => Math.abs(Math.log2(v / r)) < 0.08);
  if (mark) r = mark;
  simRateValue = r;
  $('scen-rate-label').textContent = `${r < 0.1 ? r.toFixed(2) : r < 1 ? Number(r.toFixed(2)) : Number(r.toFixed(1))}x`;
  simRate.closest('label').classList.toggle('slow', r < 1);
  rigView.setTimeScale(r);
}
simRate.addEventListener('input', syncSimRate);
simRate.addEventListener('dblclick', () => {
  simRate.value = '0';
  syncSimRate();
});
syncSimRate();

const animate = $('animate-travel');
animate.addEventListener('change', () => rigView.setAnimate(animate.checked));
rigView.setAnimate(animate.checked);

$('legend').innerHTML = [
  ['#4ade80', 'contact patch: grip ≥ 1 on the chosen surface'],
  ['#facc15', 'patch: reduced grip'],
  ['#f43f5e', 'patch: poor grip / missing part'],
  ['#e879f9', 'value is overridden'],
  ['#f5c542', 'hovered part in the catalogue'],
  ['#38bdf8', 'airflow (denser = more drag)'],
  ['#fb7185', 'brakes (size = brake factor, glow = braking)'],
  ['#f43f5e', 'playback: bump stop (gauge by each wheel = compression vs bottom-out), hits'],
  ['#e2c9a0', 'playback: landing dust (red = over the safe landing speed)'],
  ['#fbbf24', 'playback: g-meter, wheel load rings, CG shift'],
  ['#22d3ee', 'playback: slip angle (heading vs travel)'],
]
  .map(([c, t]) => `<span><i style="background:${c}"></i>${esc(t)}</span>`)
  .join('');

function renderProblems() {
  const probs = state.derived.problems || [];
  $('problems').innerHTML = probs.map((p) => `<span class="prob${/missing|no |empty/i.test(p) ? ' bad' : ''}">⚠ ${esc(p)}</span>`).join('');
  $('problems').title = probs.join('\n');
}

// --- catalogue ---------------------------------------------------------------------------------
const catalogue = initCatalogue({
  root: $('catalogue'),
  tooltip: $('tooltip'),
  state,
  mods,
  toast,
  onHoverSlot: (slot, partId) => {
    rigView.setHighlight(slot, partId);
    catalogue?.highlightSlot?.(slot);
  },
});

// --- parameter readout -------------------------------------------------------------------------
initParamsPanel({ root: $('params'), derivedRoot: $('derived'), resetAll: $('reset-all'), state });

// --- scenarios ---------------------------------------------------------------------------------
const liveToggle = $('scen-live');
initScenarioView({
  els: {
    select: $('scen-select'),
    knobs: $('scen-knobs'),
    blurb: $('scen-blurb'),
    scrub: $('scen-scrub'),
    time: $('scen-time'),
    play: $('scen-play'),
    restart: $('scen-restart'),
    body: $('scen-body'),
    view: $('scen-view'),
    strip: $('scen-strip'),
    chart: $('scen-chart'),
    readout: $('scen-readout'),
    compareSelect: $('compare-select'),
    compareKeys: $('compare-keys'),
  },
  state,
  mods,
  getColor: () => parts.LIVERY_COLORS[parts.getBuildColorIdx(state.build)]?.hex || '#2da5ff',
  getRate: () => simRateValue,
  onFrame: (f, recent) => rigView.setLive(liveToggle.checked ? f : null, recent),
});

// --- every change ------------------------------------------------------------------------------
function onChange() {
  syncTopBar();
  renderProblems();
  rigView.setData(state.derived);
  const n = Object.keys(state.overrides).length;
  const count = $('override-count');
  count.textContent = String(n);
  count.classList.toggle('hidden', n === 0);
  count.title = `${n} override${n === 1 ? '' : 's'} active`;
}
state.onChange(onChange);
onChange();
