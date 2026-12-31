// Main UI Controller for the Full Send Balance Simulator.

import { VEHICLES, applyBuildToSpec, SPEED_TO_MPH } from '/shared/config.js';
import {
  CHASSIS_CATALOG,
  QUALITY_LIST,
  getPartsForSlot,
  computeBuildStats,
  formatDrivetrainLabel,
  buildOptionSlotCount,
} from '/shared/parts-data.js';
import { DISPLAY_REQUIRED_SLOTS } from '/shared/part-order.js';
import {
  MAX_SIM_CARS,
  DEFAULT_DRIVER_SKILL,
  DRIVER_SKILL_PRESETS,
  CAR_PALETTE,
  CHASSIS_ORDER,
  CHASSIS_SHORT_NAMES,
  getSavedTemplates,
  createCarEntryFromTemplate,
  cloneCarEntry,
  defaultTemplateBuild,
} from './roster.js';
import { getTemplateById, getTemplatesByRole, instantiateTemplateBuild } from '/shared/vehicle-templates.js';
import { buildReadout, readoutRows } from '/shared/build-readout.js';
import { BalanceSimEngine, FIXED_DT, getSurfaceName } from './sim-engine.js';
import { cupAssist, cupMastery } from '/shared/ai/skill.js';
import { summarizeEvent } from './decision-trace.js';
import { MapView } from './map-view.js';
import { ChaseView3D } from './chase-3d.js';

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------
const engine = new BalanceSimEngine();
let cars = [];
let selectedCarId = null;
let chasedCarId = null;
let simSpeed = 1;
let buildDirtyDuringRace = false;
// NPC Decisions panel: the history event picked for inspection, and what the list last showed.
let npcSelectedEvent = null;
let npcHistoryKey = '';

// DOM Elements
const mapSelect = document.getElementById('map-select');
const weatherSelect = document.getElementById('weather-select');
const lapsInput = document.getElementById('laps-input');
const btnPlayPause = document.getElementById('btn-play-pause');
const btnReset = document.getElementById('btn-reset');
const btnStep = document.getElementById('btn-step');
const speedSelect = document.getElementById('speed-select');
const btnInstantFinish = document.getElementById('btn-instant-finish');
const btnExportJson = document.getElementById('btn-export-json');
const btnCopyJson = document.getElementById('btn-copy-json');
const trailModeSelect = document.getElementById('trail-mode-select');
const btnBoulders = document.getElementById('btn-boulders');
const btnCollisions = document.getElementById('btn-collisions');
const btnOvSurface = document.getElementById('btn-ov-surface');
const btnOvHeight = document.getElementById('btn-ov-height');
const btnOvSplines = document.getElementById('btn-ov-splines');
const btnFitView = document.getElementById('btn-fit-view');
const seedInput = document.getElementById('seed-input');
const btnOvCorridor = document.getElementById('btn-ov-corridor');
const btnNpcTrace = document.getElementById('btn-npc-trace');
const btnOvDecisions = document.getElementById('btn-ov-decisions');
const npcIntent = document.getElementById('npc-intent');
const npcSummary = document.getElementById('npc-summary');
const npcLines = document.getElementById('npc-lines');
const npcManeuver = document.getElementById('npc-maneuver');
const npcRoutes = document.getElementById('npc-routes');
const npcFilter = document.getElementById('npc-filter');
const npcHistory = document.getElementById('npc-history');
const npcEventDetail = document.getElementById('npc-event-detail');
const btnNpcExportJson = document.getElementById('btn-npc-export-json');
const btnNpcExportCsv = document.getElementById('btn-npc-export-csv');

const addTemplateSelect = document.getElementById('add-template-select');
const btnAddTemplateDefault = document.getElementById('btn-add-template-default');
const btnPresetMax = document.getElementById('btn-preset-max');
const btnPresetMin = document.getElementById('btn-preset-min');
const btnClearCars = document.getElementById('btn-clear-cars');
const carCountEl = document.getElementById('car-count');
const btnTrailsAll = document.getElementById('btn-trails-all');
const btnTrailsNone = document.getElementById('btn-trails-none');
const rosterModeTag = document.getElementById('roster-mode-tag');
const carRosterEl = document.getElementById('car-roster');

const inspEmpty = document.getElementById('inspector-empty');
const inspContent = document.getElementById('inspector-content');
const inspColorDot = document.getElementById('insp-color-dot');
const inspName = document.getElementById('insp-name');
const inspChassis = document.getElementById('insp-chassis');
const inspChassisQuality = document.getElementById('insp-chassis-quality');
const inspSkillPreset = document.getElementById('insp-skill-preset');
const inspSkillNum = document.getElementById('insp-skill-num');
const editPendingBanner = document.getElementById('edit-pending-banner');

const telStatusBadge = document.getElementById('tel-status-badge');
const telSpeed = document.getElementById('tel-speed');
const telMaxSpeed = document.getElementById('tel-max-speed');
const telGear = document.getElementById('tel-gear');
const telSurface = document.getElementById('tel-surface');
const telElev = document.getElementById('tel-elev');
const telRoute = document.getElementById('tel-route');
const telAvgs = document.getElementById('tel-avgs');
const telWalls = document.getElementById('tel-walls');
const telIntPct = document.getElementById('tel-int-pct');
const telIntBar = document.getElementById('tel-int-bar');
const telDmgBreakdown = document.getElementById('tel-dmg-breakdown');
const telLaps = document.getElementById('tel-laps');

const statWeightBadge = document.getElementById('stat-weight-badge');
const inspStatsGrid = document.getElementById('insp-stats-grid');
const requiredPartsList = document.getElementById('required-parts-list');
const optCountEl = document.getElementById('opt-count');
const addOptSelect = document.getElementById('add-opt-select');
const btnAddOpt = document.getElementById('btn-add-opt');
const btnResetTemplate = document.getElementById('btn-reset-template');
const optionalPartsList = document.getElementById('optional-parts-list');

const statusClock = document.getElementById('status-clock');
const statusMap = document.getElementById('status-map');
const statusCursor = document.getElementById('status-cursor');
const statusSurface = document.getElementById('status-surface');
const statusElev = document.getElementById('status-elev');
const toastEl = document.getElementById('toast');

const viewportWrap = document.getElementById('viewport-wrap');
const chasePane = document.getElementById('chase-3d-pane');
const chaseDot = document.getElementById('chase-3d-dot');
const chaseTitle = document.getElementById('chase-3d-title');
const chaseHud = document.getElementById('chase-3d-hud');
const btnChaseExpand = document.getElementById('btn-chase-expand');
const btnChaseClose = document.getElementById('btn-chase-close');
const chaseView = new ChaseView3D(document.getElementById('chase-3d-canvas'));

let toastTimer = null;
function showToast(msg) {
  toastEl.textContent = msg;
  toastEl.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.add('hidden'), 2400);
}

function pickUnusedColor() {
  const used = new Set(cars.map((c) => c.color));
  for (const col of CAR_PALETTE) {
    if (!used.has(col)) return col;
  }
  return CAR_PALETTE[cars.length % CAR_PALETTE.length];
}

function getSelectedEntry() {
  return cars.find((c) => c.id === selectedCarId) || null;
}

// ---------------------------------------------------------------------------
// MapView Setup
// ---------------------------------------------------------------------------
const mapView = new MapView(document.getElementById('map-canvas'), {
  onSelectCar(carId) {
    selectCar(carId);
  },
  // Latest recorded decisions of a car (decision overlay); null when the trace is off.
  traceFor(carId) {
    return engine.trace.enabled ? engine.trace.cars.get(carId) || null : null;
  },
  onHover(wx, wy) {
    if (wx == null || wy == null || !engine.track) {
      statusCursor.textContent = 'X: — Y: —';
      statusSurface.textContent = 'Surface: —';
      statusElev.textContent = 'Elev: —';
      return;
    }
    const ix = Math.floor(wx);
    const iy = Math.floor(wy);
    const surf = engine.track.getSurfaceAt(ix, iy);
    const elev = engine.track.getHeightAt(ix, iy);
    statusCursor.textContent = `X: ${ix} Y: ${iy}`;
    statusSurface.textContent = `Surface: ${getSurfaceName(surf)}`;
    statusElev.textContent = `Elev: ${elev.toFixed(1)}`;
  },
});

// ---------------------------------------------------------------------------
// Populate Static Dropdowns
// ---------------------------------------------------------------------------
const TEMPLATE_GROUP_ORDER = [
  { key: 'ai', label: 'AI Drivers / Teacher Builds' },
  { key: 'stock', label: 'Stock / Teacher Builds' },
  { key: 'custom', label: 'Custom Templates' },
];

function populateTemplateSelect() {
  addTemplateSelect.innerHTML = '';
  const allTemplates = getSavedTemplates();
  for (const grp of TEMPLATE_GROUP_ORDER) {
    const items = allTemplates.filter((t) => (t.group || 'custom') === grp.key);
    if (items.length === 0) continue;
    const og = document.createElement('optgroup');
    og.label = grp.label;
    for (const tpl of items) {
      const opt = document.createElement('option');
      opt.value = tpl.id;
      const chName = CHASSIS_SHORT_NAMES[tpl.chassisId] || tpl.chassisId;
      const role = tpl.role ? ` ${tpl.role === 'max' ? 'Max' : (tpl.role === 'min' ? 'Min' : 'Stock')}` : '';
      opt.textContent = `${tpl.name} (${chName}${role} • ${tpl.quality || 'STANDARD'})`;
      og.appendChild(opt);
    }
    addTemplateSelect.appendChild(og);
  }
}

function initStaticSelects() {
  populateTemplateSelect();

  // Chassis select in inspector
  inspChassis.innerHTML = '';
  for (const cid of CHASSIS_ORDER) {
    const ch = CHASSIS_CATALOG[cid];
    if (!ch) continue;
    const opt = document.createElement('option');
    opt.value = cid;
    opt.textContent = `${CHASSIS_SHORT_NAMES[cid] || ch.name} (${ch.maxWeight} lb max)`;
    inspChassis.appendChild(opt);
  }

  // Chassis quality select
  inspChassisQuality.innerHTML = '';
  for (const q of QUALITY_LIST) {
    const opt = document.createElement('option');
    opt.value = q.id;
    opt.textContent = q.label;
    inspChassisQuality.appendChild(opt);
  }

  // Driver skill presets
  inspSkillPreset.innerHTML = '';
  for (const preset of DRIVER_SKILL_PRESETS) {
    const opt = document.createElement('option');
    opt.value = preset.value.toFixed(2);
    opt.textContent = preset.label;
    inspSkillPreset.appendChild(opt);
  }
  const customOpt = document.createElement('option');
  customOpt.value = 'custom';
  customOpt.textContent = 'Custom';
  inspSkillPreset.appendChild(customOpt);

  // Optional parts dropdown
  const optParts = getPartsForSlot('options');
  addOptSelect.innerHTML = '';
  for (const p of optParts) {
    const opt = document.createElement('option');
    opt.value = p.id;
    opt.textContent = `${p.name} (${p.weight} lb)`;
    addOptSelect.appendChild(opt);
  }
}

async function loadMapList() {
  const resp = await fetch('/api/maps');
  if (!resp.ok) throw new Error(`Failed to fetch map list: HTTP ${resp.status}`);
  const { gameMaps, customMaps, cups, devMaps = [] } = await resp.json();

  mapSelect.innerHTML = '';
  const cupNameMap = new Map(cups.map((c) => [c.id, c.name || c.shortName || c.id]));

  const byCup = new Map();
  for (const m of gameMaps) {
    if (!byCup.has(m.cup)) byCup.set(m.cup, []);
    byCup.get(m.cup).push(m);
  }

  for (const [cupId, list] of byCup.entries()) {
    const grp = document.createElement('optgroup');
    grp.label = cupNameMap.get(cupId) || cupId;
    for (const m of list) {
      const opt = document.createElement('option');
      opt.value = `game:${m.id}`;
      opt.textContent = `${m.name} (${m.laps}L • par ${m.parTime}s)`;
      grp.appendChild(opt);
    }
    mapSelect.appendChild(grp);
  }

  if (devMaps.length > 0) {
    const grp = document.createElement('optgroup');
    grp.label = 'Dev Maps';
    for (const m of devMaps) {
      const opt = document.createElement('option');
      opt.value = `dev:${m.id}`;
      opt.textContent = `${m.name} v${m.version} (${m.laps}L)`;
      grp.appendChild(opt);
    }
    mapSelect.appendChild(grp);
  }

  if (customMaps.length > 0) {
    const grp = document.createElement('optgroup');
    grp.label = 'Custom Maps';
    for (const m of customMaps) {
      const opt = document.createElement('option');
      opt.value = `custom:${m.id}`;
      opt.textContent = `${m.name} (${m.laps}L)`;
      grp.appendChild(opt);
    }
    mapSelect.appendChild(grp);
  }
}

async function selectAndLoadMap(encodedValue) {
  const [source, id] = encodedValue.split(':');
  if (!source || !id) return;
  try {
    engine.state = 'idle';
    const bundle = await engine.loadMap(source, id);
    lapsInput.value = bundle.mapDef.laps || 3;
    engine.setTotalLaps(lapsInput.value);
    mapView.setMap(bundle, engine.track, engine.weather);
    chaseView.syncMap(bundle, engine.track, engine.weather);
    statusMap.textContent = `Map: ${bundle.mapDef.name} (${bundle.mapDef.size || 1024}px • par ${bundle.mapDef.parTime || '—'}s)`;
    resetSimulation();
  } catch (err) {
    showToast(`Map load error: ${err.message}`);
  }
}

// ---------------------------------------------------------------------------
// Roster Management
// ---------------------------------------------------------------------------
function addTemplateCar(templateId, qualityOverride = null) {
  if (cars.length >= MAX_SIM_CARS) {
    showToast(`Maximum ${MAX_SIM_CARS} cars reached.`);
    return;
  }
  const tpl = getTemplateById(templateId);
  if (!tpl) {
    showToast(`Template "${templateId}" not found.`);
    return;
  }
  const entry = createCarEntryFromTemplate(tpl, qualityOverride, pickUnusedColor());
  if (qualityOverride && qualityOverride !== (tpl.quality || 'STANDARD')) {
    entry.name = `${tpl.name} (${qualityOverride === 'STANDARD' ? 'STD' : qualityOverride})`;
    entry.build.name = entry.name;
  }
  cars.push(entry);
  selectCar(entry.id);
  onRosterChanged();
}

function duplicateCar(carId) {
  if (cars.length >= MAX_SIM_CARS) {
    showToast(`Maximum ${MAX_SIM_CARS} cars reached.`);
    return;
  }
  const src = cars.find((c) => c.id === carId);
  if (!src) return;
  const copy = cloneCarEntry(src, pickUnusedColor());
  cars.push(copy);
  selectCar(copy.id);
  onRosterChanged();
}

function removeCar(carId) {
  const idx = cars.findIndex((c) => c.id === carId);
  if (idx === -1) return;
  cars.splice(idx, 1);
  if (selectedCarId === carId) {
    selectedCarId = cars[0] ? cars[0].id : null;
  }
  if (chasedCarId === carId) {
    setChasedCar(null);
  }
  onRosterChanged();
}

function setChasedCar(carId) {
  chasedCarId = carId || null;
  if (!chasedCarId) {
    chasePane.classList.add('hidden');
    chasePane.classList.remove('expanded');
    viewportWrap.classList.remove('hidden');
    btnChaseExpand.textContent = 'Expand';
    renderRoster();
    return;
  }
  const entry = cars.find((c) => c.id === chasedCarId);
  if (!entry) {
    setChasedCar(null);
    return;
  }
  chaseDot.style.background = entry.color;
  chaseTitle.textContent = `3D CHASE — ${entry.name}`;
  chasePane.classList.remove('hidden');
  const sc = engine.getCarById(chasedCarId);
  if (sc) {
    chaseView.snapToRacer(sc.racer, engine.track);
  }
  if (selectedCarId !== chasedCarId) {
    selectCar(chasedCarId);
  } else {
    renderRoster();
  }
}

function loadRolePreset(role) {
  cars = getTemplatesByRole(role)
    .slice(0, MAX_SIM_CARS)
    .map((tpl, idx) => createCarEntryFromTemplate(tpl, null, CAR_PALETTE[idx % CAR_PALETTE.length]));
  selectedCarId = cars[0] ? cars[0].id : null;
  onRosterChanged();
}

function onRosterChanged() {
  resetSimulation();
  renderRoster();
  renderInspector();
}

function selectCar(carId) {
  selectedCarId = carId;
  if (npcSelectedEvent) {
    npcSelectedEvent = null;
    npcEventDetail.classList.add('hidden');
    mapView.setFocusEvent(null);
  }
  npcHistoryKey = '';
  renderRoster();
  renderInspector();
}

function markBuildEdited() {
  if (engine.state === 'idle') {
    engine.setupRace(cars);
    buildDirtyDuringRace = false;
  } else {
    buildDirtyDuringRace = true;
  }
  editPendingBanner.classList.toggle('hidden', !buildDirtyDuringRace);
  renderInspectorStats();
  renderRoster();
}

// ---------------------------------------------------------------------------
// Simulation Controls
// ---------------------------------------------------------------------------
function resetSimulation() {
  buildDirtyDuringRace = false;
  npcSelectedEvent = null;
  npcHistoryKey = '';
  npcEventDetail.classList.add('hidden');
  mapView.setFocusEvent(null);
  editPendingBanner.classList.add('hidden');
  engine.setTotalLaps(lapsInput.value);
  engine.setupRace(cars);
  if (chasedCarId) {
    const sc = engine.getCarById(chasedCarId);
    if (sc) chaseView.snapToRacer(sc.racer, engine.track);
  }
  updateTransportButtons();
  renderRoster();
  renderTelemetry();
}

function togglePlayPause() {
  if (!engine.track) return;
  if (cars.length === 0) {
    showToast('Add at least 1 car to start a race.');
    return;
  }
  if (engine.state === 'running') {
    engine.state = 'paused';
  } else {
    if (engine.state === 'finished' || buildDirtyDuringRace || engine.simCars.length !== cars.length) {
      resetSimulation();
    }
    engine.state = 'running';
  }
  updateTransportButtons();
}

function stepOnce() {
  if (!engine.track || cars.length === 0) return;
  if (engine.state === 'finished' || engine.simCars.length !== cars.length) {
    resetSimulation();
  }
  engine.state = 'paused';
  engine.stepTick();
  updateTransportButtons();
  renderRoster();
  renderTelemetry();
}

function instantFinish() {
  if (!engine.track || cars.length === 0) {
    showToast('Add at least 1 car first.');
    return;
  }
  if (engine.state === 'finished' || buildDirtyDuringRace || engine.simCars.length !== cars.length) {
    resetSimulation();
  }
  engine.runToFinish();
  updateTransportButtons();
  renderRoster();
  renderTelemetry();
}

function updateTransportButtons() {
  if (engine.state === 'running') {
    btnPlayPause.textContent = 'Pause';
    btnPlayPause.classList.remove('btn-primary');
  } else if (engine.state === 'paused') {
    btnPlayPause.textContent = 'Resume';
    btnPlayPause.classList.add('btn-primary');
  } else if (engine.state === 'finished') {
    btnPlayPause.textContent = 'Re-Run';
    btnPlayPause.classList.add('btn-primary');
  } else {
    btnPlayPause.textContent = 'Start Race';
    btnPlayPause.classList.add('btn-primary');
  }

  rosterModeTag.textContent =
    engine.state === 'running'
      ? 'LIVE'
      : engine.state === 'finished'
        ? 'FINAL'
        : engine.state === 'paused'
          ? 'PAUSED'
          : 'GRID';

  const canExport = engine.state === 'finished' && engine.simCars.length > 0;
  btnExportJson.disabled = !canExport;
  btnCopyJson.disabled = !canExport;
  btnExportJson.classList.toggle('btn-primary', canExport);
}

// ---------------------------------------------------------------------------
// Rendering: Roster & Standings (stable DOM nodes in fixed roster order)
// ---------------------------------------------------------------------------
const rosterCardMap = new Map();

function createRosterCard(entry) {
  const card = document.createElement('div');
  card.className = 'car-card';
  card.dataset.carId = entry.id;
  card.innerHTML = `
    <div class="car-card-top">
      <span class="rank-badge"></span>
      <span class="color-dot"></span>
      <span class="car-card-name"></span>
      <div class="car-card-actions">
        <button class="icon-btn cam3d" title="Toggle 3D Chase View">3D</button>
        <button class="icon-btn trail" title="Toggle Trail">TR</button>
        <button class="icon-btn dup" title="Duplicate Car">+</button>
        <button class="icon-btn del" title="Remove Car">&times;</button>
      </div>
    </div>
    <div class="car-card-meta">
      <span class="car-card-sub"></span>
      <span class="car-card-status"></span>
    </div>
    <div class="mini-bar-track">
      <div class="mini-bar-fill"></div>
    </div>
  `;

  card.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || e.target.closest('button')) return;
    selectCar(entry.id);
  });
  card.querySelector('.cam3d').addEventListener('click', (e) => {
    e.stopPropagation();
    setChasedCar(chasedCarId === entry.id ? null : entry.id);
  });
  card.querySelector('.trail').addEventListener('click', (e) => {
    e.stopPropagation();
    entry.showTrail = !entry.showTrail;
    renderRoster();
  });
  card.querySelector('.dup').addEventListener('click', (e) => {
    e.stopPropagation();
    duplicateCar(entry.id);
  });
  card.querySelector('.del').addEventListener('click', (e) => {
    e.stopPropagation();
    removeCar(entry.id);
  });

  return {
    card,
    rankEl: card.querySelector('.rank-badge'),
    dotEl: card.querySelector('.color-dot'),
    nameEl: card.querySelector('.car-card-name'),
    cam3dBtn: card.querySelector('.cam3d'),
    trailBtn: card.querySelector('.trail'),
    subEl: card.querySelector('.car-card-sub'),
    statusEl: card.querySelector('.car-card-status'),
    barEl: card.querySelector('.mini-bar-fill'),
  };
}

function renderRoster() {
  carCountEl.textContent = String(cars.length);

  // Compute live race rank badges without reordering cards in the side menu
  const hasSim = engine.simCars.length === cars.length && engine.tickCount > 0;
  const orderedSim = hasSim ? engine.getStandings() : null;
  const rankById = new Map();
  if (orderedSim) {
    orderedSim.forEach((sc, idx) => rankById.set(sc.carId, idx + 1));
  }

  // Remove cards for deleted cars
  const activeIds = new Set(cars.map((c) => c.id));
  for (const [id, refs] of rosterCardMap.entries()) {
    if (!activeIds.has(id)) {
      refs.card.remove();
      rosterCardMap.delete(id);
    }
  }

  // Create missing cards & update all cards in place (fixed roster order)
  for (let i = 0; i < cars.length; i++) {
    const entry = cars[i];
    let refs = rosterCardMap.get(entry.id);
    if (!refs) {
      refs = createRosterCard(entry);
      rosterCardMap.set(entry.id, refs);
      carRosterEl.appendChild(refs.card);
    }

    const sc = engine.getCarById(entry.id);
    const rank = hasSim ? (rankById.get(entry.id) || (i + 1)) : (i + 1);
    const stats = sc ? sc.stats : computeBuildStats(entry.build);
    const spec = sc ? sc.spec : applyBuildToSpec(VEHICLES[0], stats);
    const r = sc ? sc.racer : null;
    const t = sc ? sc.telemetry : null;

    // The speed the build really reaches (rated, or less where its gearing revs out first).
    let statusText = `${Math.round((spec.gearedTopSpeed ?? spec.topSpeed) * SPEED_TO_MPH)} MPH max`;
    let statusClass = 'car-card-status';
    let intPct = 100;

    if (r && engine.tickCount > 0) {
      intPct = Math.max(0, Math.round(r.integrity));
      if (r.finished && !r.exploded) {
        statusText = `${r.finishTime.toFixed(2)}s`;
        statusClass = 'car-card-status fin';
      } else if (r.exploded) {
        statusText = `${t.wreckReason || 'WRECK'} @ ${(t.lastProgress * 100 / engine.totalLaps).toFixed(0)}%`;
        statusClass = 'car-card-status wreck';
      } else {
        const lapNum = Math.min(engine.totalLaps, r.lap || 1);
        statusText = `L${lapNum}/${engine.totalLaps} • ${Math.round(t.mph)} MPH`;
      }
    }

    const intColor = intPct > 60 ? '#34d399' : intPct > 30 ? '#facc15' : '#ff5a67';
    const chassisShort = CHASSIS_SHORT_NAMES[entry.build.chassisId] || entry.build.chassisId;

    refs.card.classList.toggle('selected', entry.id === selectedCarId);
    refs.cam3dBtn.classList.toggle('active', entry.id === chasedCarId);
    refs.trailBtn.classList.toggle('active', Boolean(entry.showTrail));
    refs.rankEl.textContent = hasSim ? `#${rank}` : `C${i + 1}`;
    refs.rankEl.classList.toggle('rank-1', hasSim && rank === 1);
    refs.dotEl.style.background = entry.color;
    refs.nameEl.textContent = entry.name;
    refs.nameEl.title = entry.name;
    refs.subEl.textContent = `${chassisShort} • ${stats.totalWeight} lb${stats.isOverweight ? '!' : ''}`;
    refs.statusEl.textContent = statusText;
    refs.statusEl.className = statusClass;
    refs.barEl.style.width = `${intPct}%`;
    refs.barEl.style.background = intColor;
  }
}

// ---------------------------------------------------------------------------
// Rendering: Selected Car Inspector & Part Editor
// ---------------------------------------------------------------------------
function renderInspector() {
  const entry = getSelectedEntry();
  if (!entry) {
    inspEmpty.classList.remove('hidden');
    inspContent.classList.add('hidden');
    return;
  }

  inspEmpty.classList.add('hidden');
  inspContent.classList.remove('hidden');

  inspColorDot.style.background = entry.color;
  inspName.value = entry.name;
  inspChassis.value = entry.build.chassisId;
  inspChassisQuality.value = entry.build.chassisQuality || 'STANDARD';
  syncSkillInputs(entry.driverSkill ?? DEFAULT_DRIVER_SKILL);
  editPendingBanner.classList.toggle('hidden', !buildDirtyDuringRace);

  renderInspectorStats();
  renderRequiredPartsEditor(entry);
  renderOptionalPartsEditor(entry);
  renderTelemetry();
}

function renderInspectorStats() {
  const entry = getSelectedEntry();
  if (!entry) return;
  const stats = computeBuildStats(entry.build);
  const spec = applyBuildToSpec(VEHICLES[0], stats);

  statWeightBadge.textContent = `${stats.totalWeight} / ${stats.maxWeight} lbs${stats.isOverweight ? ' OVER!' : ''}`;
  statWeightBadge.classList.toggle('overweight', stats.isOverweight);

  const readout = buildReadout(stats, spec);
  // Star rating, raw points, and the effective gain of one more point past the soft cap.
  const statCell = (key) => {
    const d = stats.statDetails && stats.statDetails[key];
    const marginal = d && Number.isFinite(d.marginal) ? ` Δ${d.marginal.toFixed(3)}` : '';
    return `${stats.stars[key].toFixed(1)}★ (${stats.totals[key].toFixed(1)}${marginal})`;
  };
  const items = [
    ...readoutRows(readout),
    ['Drive / Trans', `${formatDrivetrainLabel(stats.drivetrainMode)} / ${stats.transmissionMode} ${stats.maxGears}G`],
    ['Handling', statCell('handling')],
    ['Lift', statCell('lift')],
    ['Power', statCell('power')],
    ['Torque', statCell('torque')],
    ['Lift Armor', `${Math.round(stats.liftArmor * 100)}%`],
    ['Impact Armor', `${Math.round(stats.impactArmor * 100)}%`],
    ['Wear Armor', `${Math.round(stats.wearArmor * 100)}%`],
    ['Race Ready', stats.isRaceReady ? 'YES' : `MISSING (${stats.missingRequired.length})`],
  ];
  if (readout.mech.length > 0) {
    items.push(['Mech Profile', readout.mech.map((m) => `${m.field} ${Number(m.value.toFixed(3))}`).join(', ')]);
  }

  inspStatsGrid.innerHTML = items
    .map(([k, v]) => {
      const wide = String(v).length > 24 ? ' wide' : '';
      return `<div class="stat-item${wide}"><span class="k">${k}</span><span class="v">${v}</span></div>`;
    })
    .join('');
}

function buildQualitySelect(currentQuality, onChange) {
  const sel = document.createElement('select');
  for (const q of QUALITY_LIST) {
    const opt = document.createElement('option');
    opt.value = q.id;
    opt.textContent = q.label;
    sel.appendChild(opt);
  }
  sel.value = currentQuality || 'STANDARD';
  sel.addEventListener('change', () => onChange(sel.value));
  return sel;
}

function renderRequiredPartsEditor(entry) {
  requiredPartsList.innerHTML = '';
  for (const slot of DISPLAY_REQUIRED_SLOTS) {
    const inst = entry.build.parts[slot.key];
    const slotParts = getPartsForSlot(slot.key);

    const row = document.createElement('div');
    row.className = 'part-row';

    const lbl = document.createElement('span');
    lbl.className = 'part-slot-label';
    lbl.textContent = slot.label;
    lbl.title = slot.label;

    const partSel = document.createElement('select');
    for (const p of slotParts) {
      const opt = document.createElement('option');
      opt.value = p.id;
      opt.textContent = `${p.name} (${p.weight} lb)`;
      partSel.appendChild(opt);
    }
    if (inst && inst.partId) {
      partSel.value = inst.partId;
    }
    partSel.addEventListener('change', () => {
      const prevQ = entry.build.parts[slot.key]?.quality || 'STANDARD';
      entry.build.parts[slot.key] = { partId: partSel.value, quality: prevQ, broken: false };
      markBuildEdited();
    });

    const qSel = buildQualitySelect(inst?.quality || 'STANDARD', (newQ) => {
      if (entry.build.parts[slot.key]) {
        entry.build.parts[slot.key].quality = newQ;
        markBuildEdited();
      }
    });

    row.appendChild(lbl);
    row.appendChild(partSel);
    row.appendChild(qSel);
    requiredPartsList.appendChild(row);
  }
}

function renderOptionalPartsEditor(entry) {
  const opts = entry.build.parts.options || [];
  optCountEl.textContent = `${opts.length}/${buildOptionSlotCount(entry.build)}`;
  optionalPartsList.innerHTML = '';

  const allOptParts = getPartsForSlot('options');

  opts.forEach((inst, idx) => {
    const row = document.createElement('div');
    row.className = 'part-row opt-row';

    const partSel = document.createElement('select');
    for (const p of allOptParts) {
      const opt = document.createElement('option');
      opt.value = p.id;
      opt.textContent = `${p.name} (${p.weight} lb)`;
      partSel.appendChild(opt);
    }
    partSel.value = inst.partId;
    partSel.addEventListener('change', () => {
      inst.partId = partSel.value;
      markBuildEdited();
    });

    const qSel = buildQualitySelect(inst.quality || 'STANDARD', (newQ) => {
      inst.quality = newQ;
      markBuildEdited();
    });

    const delBtn = document.createElement('button');
    delBtn.className = 'icon-btn del';
    delBtn.title = 'Remove Option';
    delBtn.innerHTML = '&times;';
    delBtn.addEventListener('click', () => {
      opts.splice(idx, 1);
      renderOptionalPartsEditor(entry);
      markBuildEdited();
    });

    row.appendChild(partSel);
    row.appendChild(qSel);
    row.appendChild(delBtn);
    optionalPartsList.appendChild(row);
  });
}

// ---------------------------------------------------------------------------
// Rendering: Live Telemetry for Selected Car
// ---------------------------------------------------------------------------
function renderTelemetry() {
  statusClock.textContent = `Time: ${engine.raceTime.toFixed(2)}s`;

  const sc = engine.getCarById(selectedCarId);
  if (!sc) return;
  const r = sc.racer;
  const t = sc.telemetry;

  // Status pill
  telStatusBadge.className = 'status-pill';
  if (r.finished && !r.exploded) {
    telStatusBadge.textContent = `FIN ${r.finishTime.toFixed(2)}s`;
    telStatusBadge.classList.add('finished');
  } else if (r.exploded) {
    telStatusBadge.textContent = t.wreckReason || 'WRECKED';
    telStatusBadge.classList.add('wrecked');
  } else if (engine.state === 'running') {
    telStatusBadge.textContent = `LAP ${Math.min(engine.totalLaps, r.lap || 1)}/${engine.totalLaps}`;
    telStatusBadge.classList.add('running');
  } else {
    telStatusBadge.textContent = engine.tickCount > 0 ? 'PAUSED' : 'READY';
  }

  telSpeed.textContent = `${t.mph.toFixed(1)} MPH`;
  telMaxSpeed.textContent = `${t.maxMph.toFixed(1)} MPH`;
  telGear.textContent = `G${r.gear || 1} / ${Math.round((r.rpm || 0) * 100)}%`;
  telSurface.textContent = getSurfaceName(r.surface);
  telElev.textContent = `${(r.z || 0).toFixed(1)} / ${(t.slope * 100).toFixed(0)}%`;

  const onBranch = r.ai && r.ai.activeBranchIdx >= 0;
  telRoute.textContent = `${onBranch ? `Branch #${r.ai.activeBranchIdx + 1}` : 'Main'} • ${t.airEvents} air (${t.airTimeTotal.toFixed(1)}s)`;

  const avgPave = t.paveFrames > 0 ? (t.paveSpeedSum / t.paveFrames) * SPEED_TO_MPH : 0;
  const avgOff = t.offroadFrames > 0 ? (t.offroadSpeedSum / t.offroadFrames) * SPEED_TO_MPH : 0;
  telAvgs.textContent = `${avgPave.toFixed(0)} / ${avgOff.toFixed(0)} MPH`;
  telWalls.textContent = `${t.wallHits} • lift-off ${(t.crestLiftFrames * FIXED_DT).toFixed(1)}s`;

  const intPct = Math.max(0, Math.round(r.integrity));
  telIntPct.textContent = `${intPct}%`;
  telIntBar.style.width = `${intPct}%`;
  telIntBar.style.background = intPct > 60 ? '#34d399' : intPct > 30 ? '#facc15' : '#ff5a67';
  // Largest damage causes from the single damage path, then boost wear and pit repair.
  const topCauses = Object.entries(t.damageByCause || {})
    .filter(([cause, v]) => v >= 0.5 && cause !== 'boost')
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([cause, v]) => `${cause} -${Math.round(v)}`);
  telDmgBreakdown.textContent = `Dmg: -${Math.round(t.otherDmg)}${topCauses.length ? ` (${topCauses.join(', ')})` : ''} • Boost: -${Math.round(t.boostDmg)} • Pit: +${Math.round(t.pitHeal)}`;

  if (t.lapTimes.length === 0) {
    telLaps.textContent = '—';
  } else {
    telLaps.innerHTML = t.lapTimes
      .map((lt, idx) => `<span class="lap-chip">L${idx + 1}: ${lt.toFixed(2)}s</span>`)
      .join('');
  }
  renderNpcPanel(sc);
}

// ---------------------------------------------------------------------------
// Rendering: NPC Decisions (recorded from the shared AI, never recomputed here)
// ---------------------------------------------------------------------------
const fmt = (v, d = 1) => (Number.isFinite(v) ? v.toFixed(d) : '—');
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function routeDetailRow(label, d, cost) {
  if (!d) return '';
  return `<tr><td>${label}</td><td>${fmt(cost, 2)}</td><td>${fmt(d.time, 2)}</td><td>${fmt(d.stall, 2)}</td>`
    + `<td>${fmt(d.routeDamage, 1)}+${fmt(d.boulderDamage, 1)}</td><td>${fmt(d.wearPenalty, 2)}</td>`
    + `<td>${fmt(d.boostTimeSaved, 2)}/${fmt(d.driftTimeSaved, 2)}</td><td>${fmt(d.riskPenalty, 2)}</td>`
    + `<td>${esc(d.terrainClass || '—')} ${d.offShare != null ? `${Math.round(d.offShare * 100)}%off` : ''}${d.breaks ? ' BREAKS' : ''}</td></tr>`;
}

function renderNpcPanel(sc) {
  const traceOn = engine.trace.enabled;
  const rec = traceOn ? engine.trace.cars.get(sc.carId) : null;
  if (!traceOn) {
    npcIntent.textContent = 'TRACE OFF';
    npcIntent.className = 'status-pill';
    npcSummary.textContent = 'Turn on NPC Trace, then start or step the race.';
    npcLines.innerHTML = '';
    npcManeuver.innerHTML = '';
    npcRoutes.innerHTML = '';
    npcHistory.innerHTML = '';
    npcHistoryKey = '';
    return;
  }
  if (!rec) {
    npcIntent.textContent = 'NO DATA';
    npcIntent.className = 'status-pill';
    npcSummary.textContent = 'No decisions recorded yet for this car.';
    return;
  }
  const ctl = rec.latest.controls ? rec.latest.controls.data : null;
  if (ctl) {
    npcIntent.textContent = String(ctl.intent || '—').toUpperCase();
    npcIntent.className = `status-pill npc-intent-${ctl.intent}`;
    const flags = Object.entries(ctl.flags || {}).filter(([, v]) => v).map(([k]) => k);
    npcSummary.innerHTML = `<div><b>${esc(ctl.context)}</b> • skill ${fmt(ctl.skill, 3)} • pace ${fmt(ctl.pace, 3)}${ctl.trailingPlayer ? ' (trailing)' : ''}`
      + ` • int ${fmt(ctl.integrity, 0)} (boost floor ${fmt(ctl.floors && ctl.floors.boost, 0)}, drift-boost ${fmt(ctl.floors && ctl.floors.driftBoost, 0)})</div>`
      + `<div>thr ${fmt(ctl.throttle, 2)} brk ${fmt(ctl.brake, 2)} steer ${fmt(ctl.steer, 2)}${ctl.boost ? ` • <b>BOOST</b> (${esc(ctl.boostReason || '?')})` : ''}${ctl.drift ? ' • DRIFT' : ''}${ctl.reverse ? ' • REVERSE' : ''}`
      + ` • ${fmt(ctl.speed * SPEED_TO_MPH, 0)} mph vs corner ${fmt(ctl.cornerSafeSpeed * SPEED_TO_MPH, 0)} mph</div>`
      + `<div class="muted-note">${flags.length ? esc(flags.join(' • ')) : 'no caution flags'}${ctl.route ? ` • route: ${esc(ctl.route)}` : ''}</div>`;
  }
  const line = (npcSelectedEvent && npcSelectedEvent.kind === 'line' ? npcSelectedEvent : rec.latest.line);
  if (line) {
    const d = line.data;
    const rows = (d.candidates || []).map((c, i) => {
      const chosen = i === d.chosenIdx;
      return `<tr class="${chosen ? 'npc-chosen' : ''}"><td>${esc(c.label)}</td><td>${fmt(c.cost, 1)}</td><td>${(c.at || []).map((v) => fmt(v, 0)).join(' / ')}</td></tr>`;
    }).join('');
    let planNote = '';
    if (d.planner && Array.isArray(d.envelope) && d.envelope.length > 0) {
      const sp = d.envelope.map((p) => Math.min(p.v, p.vf));
      let kMin = 0;
      for (let k = 1; k < sp.length; k++) if (sp[k] < sp[kMin]) kMin = k;
      planNote = ` • planner line, cost ${fmt(d.planCost, 2)} s • slowest ${fmt(sp[kMin] * SPEED_TO_MPH, 0)} mph at point ${kMin + 1}/${sp.length} (${esc(d.envelope[kMin].surf || '')})`;
    }
    npcLines.innerHTML = `<div class="muted-note">${esc(d.guide)}${d.branchIdx >= 0 ? ` #${d.branchIdx + 1}` : ''} • tick ${line.tick} • ${d.planner ? 'replanned' : (d.held ? `held current lane ${fmt(d.currentLane, 1)} (within leeway)` : 'picked best')}${planNote}`
      + `${d.grooveOffered ? '' : ` • no groove candidate (${esc(d.grooveReason || '')})`}${d.approachBiasLane != null ? ` • branch approach ${fmt(d.approachBiasLane, 0)}` : ''}${d.pitBiasLane != null ? ` • pit ${fmt(d.pitBiasLane, 0)}` : ''}</div>`
      + `<table class="npc-table"><tr><th>lane</th><th>cost</th><th>offsets (near/mid/far)</th></tr>${rows}</table>`;
  } else {
    npcLines.innerHTML = '<div class="muted-note">—</div>';
  }
  const man = (npcSelectedEvent && npcSelectedEvent.kind === 'maneuver' ? npcSelectedEvent : rec.latest.maneuver);
  if (man && man.data.event === 'abort') {
    npcManeuver.innerHTML = `<div class="muted-note">${esc(man.data.type)} given up: ${esc(man.data.why)} • tick ${man.tick}</div>`;
  } else if (man) {
    const d = man.data;
    const rows = (d.candidates || []).map((c) => `<tr class="${c.ok && c.type === d.type && c.scale === d.scale ? 'npc-chosen' : ''}"><td>${esc(c.type)} ×${fmt(c.scale, 2)}</td>`
      + (c.ok ? `<td>${fmt(c.score, 2)}</td><td>${fmt(c.t, 2)}</td><td>${fmt(c.v * SPEED_TO_MPH, 0)}</td><td>${fmt(c.wear, 1)}</td><td>${fmt(c.driftSec, 1)}/${fmt(c.boostSec, 1)}</td>` : `<td colspan="5">${esc(c.why)}</td>`) + '</tr>').join('');
    npcManeuver.innerHTML = `<div class="muted-note"><b>${esc(d.type)}</b> ${esc(d.phase || '')} • tick ${man.tick} • judged ${fmt(d.gate, 0)} wu ahead${d.predicted && d.predicted.gain != null ? ` • saves ${fmt(d.predicted.gain, 2)} s over grip` : ''}</div>`
      + `<table class="npc-table"><tr><th>technique</th><th>score</th><th>time</th><th>exit mph</th><th>wear</th><th>drift/boost s</th></tr>${rows}</table>`;
  } else {
    npcManeuver.innerHTML = '<div class="muted-note">—</div>';
  }
  const routes = Object.values(rec.routeByBranch).sort((a, b) => a.data.branchIdx - b.data.branchIdx);
  npcRoutes.innerHTML = routes.length === 0 ? '<div class="muted-note">No fork reached yet.</div>' : routes.map((ev) => {
    const d = ev.data;
    return `<div class="npc-route ${d.take ? 'npc-take' : ''}"><div><b>Branch #${d.branchIdx + 1}</b> ${esc(d.phase)} @ t ${fmt(ev.time, 1)}s: ${d.take ? 'TAKE' : 'main'} (Δ ${fmt(d.deltaSec, 2)} s${d.committed ? ', committed' : ''})`
      + `${d.vetoes && d.vetoes.length ? ` • veto: ${esc(d.vetoes.join(', '))}` : ''}${d.reason ? ` • ${esc(d.reason)}` : ''}</div>`
      + `<table class="npc-table"><tr><th></th><th>cost</th><th>time</th><th>stall</th><th>dmg</th><th>wear$</th><th>boost/drift</th><th>risk$</th><th>terrain</th></tr>`
      + routeDetailRow('branch', d.branch, d.branchCost) + routeDetailRow('main', d.main, d.mainCost) + '</table></div>';
  }).join('');

  const kinds = npcFilter.value === 'all' ? null : new Set([npcFilter.value]);
  const hist = engine.trace.history(sc.carId, kinds);
  const key = `${sc.carId}|${npcFilter.value}|${hist.length}|${hist.length ? hist[hist.length - 1].tick : 0}|${npcSelectedEvent ? npcSelectedEvent.tick : -1}`;
  if (key !== npcHistoryKey) {
    npcHistoryKey = key;
    const shown = hist.slice(-200).reverse();
    npcHistory.innerHTML = shown.map((ev, i) => `<div class="npc-ev npc-ev-${ev.kind}${ev === npcSelectedEvent ? ' selected' : ''}" data-idx="${hist.length - 1 - i}">`
      + `<span class="npc-ev-t">${fmt(ev.time, 2)}s</span> <span class="npc-ev-k">${ev.kind}</span> ${esc(summarizeEvent(ev))}</div>`).join('');
  }
}

npcHistory.addEventListener('click', (e) => {
  const row = e.target.closest('.npc-ev');
  if (!row) return;
  const sc = engine.getCarById(selectedCarId);
  if (!sc) return;
  const kinds = npcFilter.value === 'all' ? null : new Set([npcFilter.value]);
  const ev = engine.trace.history(sc.carId, kinds)[Number(row.dataset.idx)];
  if (!ev) return;
  npcSelectedEvent = npcSelectedEvent === ev ? null : ev;
  npcEventDetail.classList.toggle('hidden', !npcSelectedEvent);
  npcEventDetail.textContent = npcSelectedEvent ? JSON.stringify(npcSelectedEvent, null, 1) : '';
  mapView.setFocusEvent(npcSelectedEvent);
  renderTelemetry();
});

npcFilter.addEventListener('change', () => {
  npcHistoryKey = '';
  renderTelemetry();
});

function npcTraceMeta() {
  const mapDef = engine.mapBundle ? engine.mapBundle.mapDef : null;
  return {
    map: mapDef ? mapDef.id : null,
    seed: engine.seed,
    weather: engine.weather,
    laps: engine.totalLaps,
    collisions: engine.collisionsEnabled,
    boulders: engine.bouldersEnabled,
    tick: engine.tickCount,
    cars: engine.simCars.map((c) => ({ name: c.entry.name, chassisId: c.entry.build.chassisId, quality: c.entry.build.chassisQuality, skill: c.entry.driverSkill, build: c.entry.build })),
  };
}

function downloadText(text, name, type) {
  const blob = new Blob([text], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
  showToast(`Exported ${name}`);
}

function npcCarNames() {
  return new Map(engine.simCars.map((c) => [c.carId, c.entry.name]));
}

btnNpcExportJson.addEventListener('click', () => {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const meta = npcTraceMeta();
  downloadText(JSON.stringify(engine.trace.toJSON(meta, npcCarNames()), null, 1), `npc-trace-${meta.map}-s${meta.seed}-${stamp}.json`, 'application/json');
});
btnNpcExportCsv.addEventListener('click', () => {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const meta = npcTraceMeta();
  downloadText(engine.trace.toCSV(npcCarNames()), `npc-trace-${meta.map}-s${meta.seed}-${stamp}.csv`, 'text/csv');
});

// ---------------------------------------------------------------------------
// Event Wiring
// ---------------------------------------------------------------------------
mapSelect.addEventListener('change', () => selectAndLoadMap(mapSelect.value));

weatherSelect.addEventListener('change', () => {
  engine.setWeather(weatherSelect.value);
  mapView.setWeather(engine.weather, engine.track);
  chaseView.syncMap(engine.mapBundle, engine.track, engine.weather);
  resetSimulation();
});

lapsInput.addEventListener('change', () => {
  engine.setTotalLaps(lapsInput.value);
  lapsInput.value = engine.totalLaps;
  resetSimulation();
});

btnPlayPause.addEventListener('click', togglePlayPause);
btnReset.addEventListener('click', resetSimulation);
btnStep.addEventListener('click', stepOnce);
btnInstantFinish.addEventListener('click', instantFinish);

btnExportJson.addEventListener('click', () => {
  if (engine.state !== 'finished' || engine.simCars.length === 0) return;
  const report = engine.exportAnalysisJSON();
  const jsonText = JSON.stringify(report, null, 2);
  const mapId = report.meta?.map?.id || 'race';
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const blob = new Blob([jsonText], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `balance-sim-${mapId}-${stamp}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
  showToast(`Exported ${a.download}`);
});

btnCopyJson.addEventListener('click', async () => {
  if (engine.state !== 'finished' || engine.simCars.length === 0) return;
  const report = engine.exportAnalysisJSON();
  const jsonText = JSON.stringify(report, null, 2);
  try {
    await navigator.clipboard.writeText(jsonText);
    showToast('Copied race analysis JSON to clipboard.');
  } catch {
    showToast('Clipboard copy blocked — use Export JSON instead.');
  }
});

speedSelect.addEventListener('change', () => {
  simSpeed = Number(speedSelect.value) || 1;
});

trailModeSelect.addEventListener('change', () => {
  mapView.setTrailMode(trailModeSelect.value);
});

btnBoulders.addEventListener('click', () => {
  const active = !btnBoulders.classList.contains('active');
  btnBoulders.classList.toggle('active', active);
  engine.setBouldersEnabled(active);
  resetSimulation();
});

btnCollisions.addEventListener('click', () => {
  const active = !btnCollisions.classList.contains('active');
  btnCollisions.classList.toggle('active', active);
  engine.setCollisionsEnabled(active);
  resetSimulation();
});

function wireOverlayBtn(btn, key) {
  btn.addEventListener('click', () => {
    const active = !btn.classList.contains('active');
    btn.classList.toggle('active', active);
    mapView.setOverlay(key, active);
  });
}
wireOverlayBtn(btnOvSurface, 'surface');
wireOverlayBtn(btnOvHeight, 'height');
wireOverlayBtn(btnOvSplines, 'splines');
wireOverlayBtn(btnOvCorridor, 'corridor');
wireOverlayBtn(btnOvDecisions, 'decisions');

btnNpcTrace.addEventListener('click', () => {
  const active = !btnNpcTrace.classList.contains('active');
  btnNpcTrace.classList.toggle('active', active);
  engine.setTraceEnabled(active);
  if (!active) {
    npcSelectedEvent = null;
    mapView.setFocusEvent(null);
    npcEventDetail.classList.add('hidden');
  }
  renderTelemetry();
});

seedInput.addEventListener('change', () => {
  engine.setSeed(seedInput.value);
  seedInput.value = engine.seed;
  resetSimulation();
});
btnFitView.addEventListener('click', () => mapView.fitToView());

btnAddTemplateDefault.addEventListener('click', () => {
  addTemplateCar(addTemplateSelect.value, null);
});

document.querySelectorAll('[data-add-tier]').forEach((btn) => {
  btn.addEventListener('click', () => {
    addTemplateCar(addTemplateSelect.value, btn.dataset.addTier);
  });
});

btnPresetMax.addEventListener('click', () => {
  setChasedCar(null);
  loadRolePreset('max');
});
btnPresetMin.addEventListener('click', () => {
  setChasedCar(null);
  loadRolePreset('min');
});
btnClearCars.addEventListener('click', () => {
  setChasedCar(null);
  cars = [];
  selectedCarId = null;
  onRosterChanged();
});

btnChaseClose.addEventListener('click', () => setChasedCar(null));
btnChaseExpand.addEventListener('click', () => {
  const expanded = chasePane.classList.toggle('expanded');
  viewportWrap.classList.toggle('hidden', expanded);
  btnChaseExpand.textContent = expanded ? 'Split' : 'Expand';
});

btnTrailsAll.addEventListener('click', () => {
  for (const c of cars) c.showTrail = true;
  renderRoster();
});

btnTrailsNone.addEventListener('click', () => {
  for (const c of cars) c.showTrail = false;
  renderRoster();
});

inspName.addEventListener('input', () => {
  const entry = getSelectedEntry();
  if (!entry) return;
  entry.name = inspName.value || 'Car';
  entry.build.name = entry.name;
  if (chasedCarId === entry.id) {
    chaseTitle.textContent = `3D CHASE — ${entry.name}`;
  }
  renderRoster();
});

inspChassis.addEventListener('change', () => {
  const entry = getSelectedEntry();
  if (!entry) return;
  entry.build.chassisId = inspChassis.value;
  renderOptionalPartsEditor(entry);
  markBuildEdited();
});

function syncSkillInputs(skillVal) {
  const clamped = Math.max(0.80, Math.min(1.25, Number(skillVal) || DEFAULT_DRIVER_SKILL));
  const formatted = clamped.toFixed(2);
  inspSkillNum.value = formatted;
  const hasPreset = DRIVER_SKILL_PRESETS.some((p) => p.value.toFixed(2) === formatted);
  inspSkillPreset.value = hasPreset ? formatted : 'custom';
  // The cup this skill drives as, and the help that cup gives its bots (CUP_ASSIST in ai/skill.js).
  const help = cupAssist({}, clamped);
  const tier = { green: 'Green Circle', blue: 'Blue Square', black: 'Black Diamond' }[cupMastery({ difficulty: clamped }).tier];
  document.getElementById('insp-skill-help').textContent = help.boost === 1 && help.drift === 1 && help.steer === 1
    ? `Drives as ${tier}: no help`
    : `Drives as ${tier}: boost wear ×${help.boost}, drift wear ×${help.drift}, steering ×${help.steer}`;
}

inspChassisQuality.addEventListener('change', () => {
  const entry = getSelectedEntry();
  if (!entry) return;
  entry.build.chassisQuality = inspChassisQuality.value;
  renderOptionalPartsEditor(entry);
  markBuildEdited();
});

inspSkillPreset.addEventListener('change', () => {
  const entry = getSelectedEntry();
  if (!entry || inspSkillPreset.value === 'custom') return;
  const val = Number(inspSkillPreset.value);
  if (!Number.isFinite(val)) return;
  entry.driverSkill = val;
  syncSkillInputs(val);
  markBuildEdited();
});

inspSkillNum.addEventListener('change', () => {
  const entry = getSelectedEntry();
  if (!entry) return;
  const val = Math.max(0.80, Math.min(1.25, Number(inspSkillNum.value) || DEFAULT_DRIVER_SKILL));
  entry.driverSkill = Number(val.toFixed(2));
  syncSkillInputs(entry.driverSkill);
  markBuildEdited();
});

document.querySelectorAll('[data-bulk-q]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const entry = getSelectedEntry();
    if (!entry) return;
    const q = btn.dataset.bulkQ;
    entry.build.chassisQuality = q;
    for (const slot of DISPLAY_REQUIRED_SLOTS) {
      if (entry.build.parts[slot.key]) {
        entry.build.parts[slot.key].quality = q;
      }
    }
    for (const opt of entry.build.parts.options || []) {
      opt.quality = q;
    }
    inspChassisQuality.value = q;
    renderRequiredPartsEditor(entry);
    renderOptionalPartsEditor(entry);
    markBuildEdited();
  });
});

btnResetTemplate.addEventListener('click', () => {
  const entry = getSelectedEntry();
  if (!entry) return;
  const src = entry.sourceTemplate || {};
  const tpl = src.templateId ? getTemplateById(src.templateId) : null;
  const fresh = tpl
    ? instantiateTemplateBuild(tpl, src.tier)
    : defaultTemplateBuild(entry.build.chassisId, entry.build.chassisQuality || 'STANDARD');
  entry.build = fresh;
  entry.name = fresh.name;
  renderInspector();
  markBuildEdited();
});

btnAddOpt.addEventListener('click', () => {
  const entry = getSelectedEntry();
  if (!entry) return;
  const partId = addOptSelect.value;
  if (!partId) return;
  if (!Array.isArray(entry.build.parts.options)) {
    entry.build.parts.options = [];
  }
  entry.build.parts.options.push({
    partId,
    quality: entry.build.chassisQuality || 'STANDARD',
    broken: false,
  });
  renderOptionalPartsEditor(entry);
  markBuildEdited();
});

// ---------------------------------------------------------------------------
// Main Animation & Fixed-Timestep Loop
// ---------------------------------------------------------------------------
let lastFrameTime = performance.now();
let accumulator = 0;
let lastUiRefresh = 0;

function frame(now) {
  const dtSec = Math.min(0.1, Math.max(0, (now - lastFrameTime) / 1000));
  lastFrameTime = now;

  if (engine.state === 'running') {
    accumulator += dtSec * simSpeed;
    let steps = 0;
    const maxStepsPerFrame = Math.max(4, Math.ceil(simSpeed * 4));
    while (accumulator >= FIXED_DT && steps < maxStepsPerFrame && engine.state === 'running') {
      engine.stepTick();
      accumulator -= FIXED_DT;
      steps++;
    }
    if (engine.state === 'finished') {
      accumulator = 0;
      updateTransportButtons();
      renderRoster();
      renderTelemetry();
    } else if (now - lastUiRefresh > 80) {
      lastUiRefresh = now;
      renderRoster();
      renderTelemetry();
    }
  } else {
    accumulator = 0;
  }

  if (!viewportWrap.classList.contains('hidden')) {
    mapView.render(engine.simCars, selectedCarId);
  }
  if (chasedCarId) {
    const chasedSc = engine.getCarById(chasedCarId);
    if (chasedSc) {
      chaseView.render(chasedSc, engine.simCars, engine.track, engine.weather, engine.particles, dtSec);
      const r = chasedSc.racer;
      const t = chasedSc.telemetry;
      chaseHud.textContent = `${Math.round(t.mph)} MPH • G${r.gear || 1} • ${getSurfaceName(r.surface)} • INT ${Math.max(0, Math.round(r.integrity))}%`;
    }
  }
  requestAnimationFrame(frame);
}

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------
async function boot() {
  initStaticSelects();
  loadRolePreset('max');
  await loadMapList();
  if (mapSelect.options.length > 0) {
    await selectAndLoadMap(mapSelect.value);
  }
  requestAnimationFrame(frame);
}

boot().catch((err) => {
  console.error(err);
  showToast(`Init error: ${err.message}`);
});
