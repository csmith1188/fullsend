// Vehicle Template Builder & Live Telemetry Readout Panel for Garage Studio

import {
  CHASSIS_LIST,
  CHASSIS_CATALOG,
  PARTS_CATALOG,
  getPartsForSlot,
  optionSlotCount,
  checkPartInstall,
  computeBuildStats,
  formatEffectsSummary,
  formatDrivetrainLabel,
  getRainforestPrice,
  STAT_BOUNDS,
} from '/shared/parts-data.js';
import { DISPLAY_REQUIRED_SLOTS } from '/shared/part-order.js';
import { VEHICLES, SPEED_TO_MPH, applyBuildToSpec } from '/shared/config.js';
import { drivelineFromSpec, engineDriveForce, gearRpm, gearTable, gearedTopSpeed, GRAVITY } from '/shared/physics.js';
import { instantiateTemplateBuild } from '/shared/vehicle-templates.js';
import { buildReadout, readoutRows, buildLegalityProblems } from '/shared/build-readout.js';

const GROUP_ORDER = ['ai', 'stock', 'custom'];
const GROUP_LABELS = {
  ai: 'AI Drivers / Teacher Builds',
  stock: 'Stock / Teacher Builds',
  custom: 'Custom Templates',
};

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function initTemplateEditor({ showToast, setStatus }) {
  let templates = [];
  let selectedId = null;
  let filterText = '';
  let previewQuality = 'STANDARD';
  let dirty = false;

  const listEl = document.getElementById('tpl-list');
  const countEl = document.getElementById('tpl-count');
  const searchEl = document.getElementById('tpl-search');
  const headingEl = document.getElementById('tpl-editor-heading');
  const qualitySel = document.getElementById('tpl-quality-select');
  const nameInput = document.getElementById('tpl-name');
  const idInput = document.getElementById('tpl-id');
  const groupSel = document.getElementById('tpl-group');
  const descInput = document.getElementById('tpl-desc');
  const chassisSel = document.getElementById('tpl-chassis');
  const reqSlotsEl = document.getElementById('tpl-required-slots');
  const optSelectEl = document.getElementById('tpl-opt-select');
  const optChipsEl = document.getElementById('tpl-options-chips');
  const optCountEl = document.getElementById('tpl-options-count');
  const telemetryEl = document.getElementById('tpl-telemetry');
  const readinessBadge = document.getElementById('tpl-readiness-badge');

  function getSelected() {
    return templates.find((t) => t.id === selectedId) || null;
  }

  function markDirty() {
    dirty = true;
    setStatus('Unsaved template changes');
  }

  function populateChassisOptions() {
    chassisSel.innerHTML = CHASSIS_LIST.map(
      (c) => `<option value="${esc(c.id)}">${esc(c.name)} (${c.baseWeight}/${c.maxWeight} lbs)</option>`
    ).join('');
  }

  function populateOptionalDropdown() {
    const opts = getPartsForSlot('options');
    optSelectEl.innerHTML = opts
      .map((p) => `<option value="${esc(p.id)}">${esc(p.name)} (${p.weight} lbs)</option>`)
      .join('');
  }

  function renderTemplateList() {
    countEl.textContent = String(templates.length);
    const q = filterText.trim().toLowerCase();
    let html = '';

    for (const grp of GROUP_ORDER) {
      const items = templates.filter((t) => {
        if ((t.group || 'custom') !== grp) return false;
        if (!q) return true;
        return (
          (t.name || '').toLowerCase().includes(q) ||
          (t.id || '').toLowerCase().includes(q) ||
          (t.chassisId || '').toLowerCase().includes(q)
        );
      });
      if (items.length === 0) continue;

      html += `<div class="tpl-group-label">${esc(GROUP_LABELS[grp] || grp)} (${items.length})</div>`;
      for (const tpl of items) {
        const active = tpl.id === selectedId ? 'active' : '';
        const ch = CHASSIS_CATALOG[tpl.chassisId];
        html += `
          <button class="tpl-item ${active}" data-tpl-id="${esc(tpl.id)}">
            <div>
              <div class="tpl-item-name">${esc(tpl.name)}</div>
              <div class="tpl-item-meta">${esc(ch ? ch.name : tpl.chassisId)}${tpl.role ? ` ${tpl.role === 'max' ? 'Max' : (tpl.role === 'min' ? 'Min' : 'Stock')}` : ''} &bull; ${esc(tpl.quality || 'STANDARD')}</div>
            </div>
            <span class="badge">${esc((tpl.options || []).length)} opt</span>
          </button>`;
      }
    }

    listEl.innerHTML = html || '<div class="hint-text">No matching templates.</div>';
    listEl.querySelectorAll('.tpl-item').forEach((btn) => {
      btn.addEventListener('click', () => {
        selectedId = btn.dataset.tplId;
        const tpl = getSelected();
        if (tpl && tpl.quality) {
          previewQuality = tpl.quality;
          qualitySel.value = previewQuality;
        }
        renderAll();
      });
    });
  }

  function renderEditorForm() {
    const tpl = getSelected();
    if (!tpl) {
      headingEl.textContent = 'Select a Template';
      return;
    }

    headingEl.textContent = `Editing: ${tpl.name}`;
    nameInput.value = tpl.name || '';
    idInput.value = tpl.id || '';
    groupSel.value = tpl.group || 'custom';
    descInput.value = tpl.desc || '';
    chassisSel.value = tpl.chassisId || 'suv_4dr';

    // Required 11 slots
    let slotsHtml = '';
    for (const slot of DISPLAY_REQUIRED_SLOTS) {
      const slotParts = getPartsForSlot(slot.key);
      const curId = (tpl.required && tpl.required[slot.key]) || '';
      const curPart = PARTS_CATALOG[curId];
      const summary = curPart
        ? formatEffectsSummary(curPart.effects, previewQuality, curPart.weight, curPart.id)
        : 'MISSING';
      slotsHtml += `
        <div class="slot-row">
          <div class="slot-row-head">
            <span>${esc(slot.label)}</span>
            <span class="slot-row-sub">${curPart ? `${curPart.weight} lbs` : '—'}</span>
          </div>
          <select data-req-slot="${esc(slot.key)}">
            ${slotParts
              .map(
                (p) =>
                  `<option value="${esc(p.id)}" ${p.id === curId ? 'selected' : ''}>${esc(p.name)} ($${p.baseCost} • ${p.weight} lb)</option>`
              )
              .join('')}
          </select>
          <div class="slot-row-sub">${esc(summary)}</div>
        </div>`;
    }
    reqSlotsEl.innerHTML = slotsHtml;

    reqSlotsEl.querySelectorAll('select[data-req-slot]').forEach((sel) => {
      sel.addEventListener('change', () => {
        const cur = getSelected();
        if (!cur) return;
        if (!cur.required) cur.required = {};
        cur.required[sel.dataset.reqSlot] = sel.value;
        markDirty();
        renderEditorForm();
        renderTelemetry();
      });
    });

    // Optional parts chips
    const optIds = Array.isArray(tpl.options) ? tpl.options : [];
    const optSlots = optionSlotCount(tpl.chassisId, tpl.quality);
    optCountEl.textContent = `${optIds.length}/${optSlots} slots`;
    if (optIds.length === 0) {
      optChipsEl.innerHTML = '<div class="hint-text">No optional parts equipped.</div>';
    } else {
      optChipsEl.innerHTML = optIds
        .map((pid, idx) => {
          const p = PARTS_CATALOG[pid];
          const label = p ? `${p.name} (${p.weight} lb)` : pid;
          return `<span class="chip">${esc(label)} <button type="button" data-rm-opt="${idx}" title="Remove">&times;</button></span>`;
        })
        .join('');
      optChipsEl.querySelectorAll('button[data-rm-opt]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const cur = getSelected();
          if (!cur || !Array.isArray(cur.options)) return;
          cur.options.splice(Number(btn.dataset.rmOpt), 1);
          markDirty();
          renderTemplateList();
          renderEditorForm();
          renderTelemetry();
        });
      });
    }
  }

  function renderTelemetry() {
    const tpl = getSelected();
    if (!tpl) {
      telemetryEl.innerHTML = '<div class="hint-text">Select a template to inspect telemetry.</div>';
      return;
    }

    const build = instantiateTemplateBuild(tpl, previewQuality);
    const stats = computeBuildStats(build);
    const spec = applyBuildToSpec(VEHICLES[0], stats);
    const readout = buildReadout(stats, spec);
    // Shipped groups must pass tools/test-build-legality.mjs; judge the template at its own quality.
    const legality = buildLegalityProblems(instantiateTemplateBuild(tpl), tpl.quality || 'STANDARD');

    // Readiness badge
    if (legality.length > 0 && tpl.group !== 'custom') {
      readinessBadge.textContent = 'NOT LEGAL';
      readinessBadge.className = 'badge badge-danger';
    } else if (!stats.isRaceReady) {
      readinessBadge.textContent = 'INCOMPLETE';
      readinessBadge.className = 'badge badge-danger';
    } else if (stats.isOverweight) {
      readinessBadge.textContent = 'OVERWEIGHT';
      readinessBadge.className = 'badge badge-warn';
    } else {
      readinessBadge.textContent = 'RACE READY';
      readinessBadge.className = 'badge badge-ok';
    }

    // The speed the build really reaches: rated speed, or less if its gearing revs out first.
    const topMph = ((spec.gearedTopSpeed ?? gearedTopSpeed(spec)) * SPEED_TO_MPH).toFixed(1);
    const launchAccelVal = spec.accel.toFixed(1);
    const weightPct = Math.min(100, Math.round((stats.totalWeight / Math.max(1, stats.maxWeight)) * 100));
    const weightFillClass = stats.isOverweight
      ? 'fill-danger'
      : weightPct > 88
        ? 'fill-warn'
        : 'fill-ok';

    // Retail cost estimate
    let retailCost = getRainforestPrice(stats.chassisDef.baseCost, previewQuality);
    for (const partId of Object.values(tpl.required || {})) {
      const def = PARTS_CATALOG[partId];
      if (def) retailCost += getRainforestPrice(def.baseCost, previewQuality);
    }
    for (const partId of tpl.options || []) {
      const def = PARTS_CATALOG[partId];
      if (def) retailCost += getRainforestPrice(def.baseCost, previewQuality);
    }

    // Per-gear wheel push (physics v5 force model, in g) at mid-range of each gear, through the
    // build's own gearing (final drive, low range, overdrive from the part profiles).
    const driveline = drivelineFromSpec(spec);
    const mass = driveline.mass ?? spec.mass ?? 1;
    const gearPush = gearTable(spec).slice(0, spec.maxGears || 5).map((g) => {
      const midSpd = spec.topSpeed * g.maxSpeedFrac * 0.55;
      const f = engineDriveForce(driveline, g.torqueMult, gearRpm(midSpd, spec.topSpeed, g.maxSpeedFrac), midSpd, { gear: g.gear });
      return { gear: g.gear, push: f / mass / GRAVITY };
    });
    const maxGearPush = Math.max(0.8, ...gearPush.map((g) => g.push));

    // Active plugin hooks & capabilities
    const hookTags = [];
    const compiled = stats._compiledHooks;
    if (compiled) {
      for (const [hName, entries] of Object.entries(compiled.sim || {})) {
        for (const e of entries) hookTags.push(`sim:${hName} (${e.partId})`);
      }
      for (const [hName, entries] of Object.entries(compiled.cosmetic || {})) {
        for (const e of entries) hookTags.push(`cosmetic:${hName} (${e.partId})`);
      }
    }
    const capTags = Object.entries(stats.capabilities || {}).map(([k, v]) => `${k}=${String(v)}`);

    const statBar = (label, norm, stars, raw, statKey, fillClass) => {
      const pct = Math.round(Math.max(0, Math.min(1, norm)) * 100);
      const b = STAT_BOUNDS[statKey];
      // Soft caps: what one more point is still worth (1.0 in the linear middle, less near the caps).
      const d = stats.statDetails && stats.statDetails[statKey];
      const marginal = d && Number.isFinite(d.marginal) ? ` &bull; next pt ${d.marginal.toFixed(2)}x` : '';
      return `
        <div class="stat-bar-block">
          <div class="stat-bar-head">
            <span class="stat-bar-label">${label} (${stars.toFixed(1)}&#9733;)</span>
            <span class="stat-bar-val">${raw >= 0 ? '+' : ''}${raw.toFixed(1)} pts [${b.min}..${b.max}]${marginal}</span>
          </div>
          <div class="bar-track"><div class="bar-fill ${fillClass}" style="width:${pct}%"></div></div>
        </div>`;
    };

    const armorBar = (label, ratio) => {
      const pct = Math.round(Math.max(0, Math.min(1, ratio)) * 100);
      return `
        <div class="stat-bar-block">
          <div class="stat-bar-head">
            <span class="stat-bar-label">${label}</span>
            <span class="stat-bar-val">${pct}%</span>
          </div>
          <div class="bar-track"><div class="bar-fill fill-armor" style="width:${pct}%"></div></div>
        </div>`;
    };

    telemetryEl.innerHTML = `
      <div class="kpi-grid">
        <div class="kpi-box">
          <div class="kpi-label">Top Speed (geared)</div>
          <div class="kpi-val">${topMph} MPH</div>
        </div>
        <div class="kpi-box">
          <div class="kpi-label">1st Launch Accel</div>
          <div class="kpi-val">${launchAccelVal} u/s&sup2;</div>
        </div>
        <div class="kpi-box">
          <div class="kpi-label">Trans / Drive</div>
          <div class="kpi-val" style="font-size:13px">${esc(stats.transmissionMode)} ${stats.maxGears}G &bull; ${esc(formatDrivetrainLabel(stats.drivetrainMode))}</div>
        </div>
        <div class="kpi-box">
          <div class="kpi-label">Est. Retail Cost</div>
          <div class="kpi-val">$${retailCost.toLocaleString()}</div>
        </div>
      </div>

      ${legality.length > 0 ? `
      <section class="card card-warn">
        <div class="card-title">${tpl.group === 'custom' ? 'Not legal to ship (fine for a custom draft)' : 'Not legal: test-build-legality will fail'}</div>
        <ul class="problem-list">${legality.map((p) => `<li>${esc(p)}</li>`).join('')}</ul>
      </section>` : ''}

      <section class="card">
        <div class="card-title">Physics v5 Readout</div>
        <div class="readout-rows">
          ${readoutRows(readout).map(([k, v]) => `<div class="readout-row"><span>${esc(k)}</span><span>${esc(v)}</span></div>`).join('')}
        </div>
      </section>

      <section class="card">
        <div class="card-title">Mechanical Profile (combined)</div>
        ${readout.mech.length === 0
          ? '<div class="hint-text">Neutral: no part changes the machine beyond its stat points.</div>'
          : `<div class="readout-rows">${readout.mech.map((m) => `<div class="readout-row"><span title="${esc(m.field)}">${esc(m.label)}</span><span>${Number(m.value.toFixed(3))}</span></div>`).join('')}</div>`}
        ${readout.chassis ? `<div class="hint-text" style="margin-top:6px">Chassis: CdA x${readout.chassis.cda}, yaw inertia x${readout.chassis.yawInertia}, ride height ${readout.chassis.clearance >= 0 ? '+' : ''}${readout.chassis.clearance}, axle ratio x${readout.chassis.axleRatio}</div>` : ''}
      </section>

      <section class="card">
        <div class="card-title">Weight Budget</div>
        <div class="stat-bar-block" style="margin-bottom:0">
          <div class="stat-bar-head">
            <span class="stat-bar-label">${stats.totalWeight.toLocaleString()} / ${stats.maxWeight.toLocaleString()} lbs</span>
            <span class="stat-bar-val">${weightPct}% (wtFactor ${spec.weightFactor.toFixed(2)})</span>
          </div>
          <div class="bar-track"><div class="bar-fill ${weightFillClass}" style="width:${weightPct}%"></div></div>
        </div>
      </section>

      <section class="card">
        <div class="card-title">Core Ratings (1.0&#9733; &ndash; 5.0&#9733;)</div>
        ${statBar('LIFT', stats.liftNorm, stats.stars.lift, stats.totals.lift, 'lift', 'fill-lift')}
        ${statBar('HANDLING', stats.handlingNorm, stats.stars.handling, stats.totals.handling, 'handling', 'fill-handling')}
        ${statBar('TORQUE', stats.torqueNorm, stats.stars.torque, stats.totals.torque, 'torque', 'fill-torque')}
        ${statBar('POWER', stats.powerNorm, stats.stars.power, stats.totals.power, 'power', 'fill-power')}
      </section>

      <section class="card">
        <div class="card-title">Armor &amp; Braking</div>
        ${armorBar('Lift Armor', stats.liftArmor)}
        ${armorBar('Impact Armor', stats.impactArmor)}
        ${armorBar('Wear Armor', stats.wearArmor)}
        <div class="kpi-grid" style="margin-top:8px">
          <div class="kpi-box">
            <div class="kpi-label">Front Brake Factor</div>
            <div class="kpi-val" style="font-size:14px">${stats.frontBrakeFactor.toFixed(2)}x</div>
          </div>
          <div class="kpi-box">
            <div class="kpi-label">Rear Brake Factor</div>
            <div class="kpi-val" style="font-size:14px">${stats.rearBrakeFactor.toFixed(2)}x</div>
          </div>
        </div>
      </section>

      <section class="card">
        <div class="card-title">Gearbox Wheel Push (${spec.maxGears}-Speed)</div>
        <div class="gear-bars">
          ${gearPush
            .map((g) => {
              const h = Math.round(Math.min(100, (g.push / maxGearPush) * 100));
              return `
                <div class="gear-col" title="Gear ${g.gear}: ${g.push.toFixed(2)} g">
                  <div class="gear-bar" style="height:${h}%"></div>
                  <div class="gear-lbl">G${g.gear}</div>
                </div>`;
            })
            .join('')}
        </div>
      </section>

      <section class="card">
        <div class="card-title">Active Plugin Hooks &amp; Capabilities</div>
        <div class="chips-wrap">
          ${
            hookTags.length === 0 && capTags.length === 0
              ? '<span class="hint-text">None (pure stat build)</span>'
              : [
                  ...hookTags.map((t) => `<span class="badge badge-hook">${esc(t)}</span>`),
                  ...capTags.map((t) => `<span class="badge badge-ok">${esc(t)}</span>`),
                ].join('')
          }
        </div>
      </section>
    `;
  }

  function renderAll() {
    renderTemplateList();
    renderEditorForm();
    renderTelemetry();
  }

  // Wire form events
  searchEl.addEventListener('input', () => {
    filterText = searchEl.value;
    renderTemplateList();
  });

  qualitySel.addEventListener('change', () => {
    previewQuality = qualitySel.value;
    const tpl = getSelected();
    if (tpl) {
      tpl.quality = previewQuality;
      markDirty();
    }
    renderAll();
  });

  nameInput.addEventListener('input', () => {
    const tpl = getSelected();
    if (!tpl) return;
    tpl.name = nameInput.value;
    markDirty();
    renderTemplateList();
    headingEl.textContent = `Editing: ${tpl.name}`;
  });

  idInput.addEventListener('change', () => {
    const tpl = getSelected();
    if (!tpl) return;
    const clean = idInput.value.trim().toLowerCase().replace(/[^a-z0-9_]/g, '_');
    if (!clean) {
      idInput.value = tpl.id;
      return;
    }
    if (templates.some((t) => t !== tpl && t.id === clean)) {
      showToast(`Template ID "${clean}" already exists`, true);
      idInput.value = tpl.id;
      return;
    }
    tpl.id = clean;
    selectedId = clean;
    idInput.value = clean;
    markDirty();
    renderTemplateList();
  });

  groupSel.addEventListener('change', () => {
    const tpl = getSelected();
    if (!tpl) return;
    tpl.group = groupSel.value;
    markDirty();
    renderTemplateList();
  });

  descInput.addEventListener('input', () => {
    const tpl = getSelected();
    if (!tpl) return;
    tpl.desc = descInput.value;
    markDirty();
  });

  chassisSel.addEventListener('change', () => {
    const tpl = getSelected();
    if (!tpl) return;
    tpl.chassisId = chassisSel.value;
    markDirty();
    renderTemplateList();
    renderEditorForm();
    renderTelemetry();
  });

  document.getElementById('btn-tpl-add-opt').addEventListener('click', () => {
    const tpl = getSelected();
    if (!tpl) return;
    const pid = optSelectEl.value;
    if (!pid) return;
    if (!Array.isArray(tpl.options)) tpl.options = [];
    const rules = checkPartInstall(PARTS_CATALOG[pid], instantiateTemplateBuild(tpl), tpl.quality);
    if (!rules.ok) {
      showToast(rules.reason, true);
      return;
    }
    tpl.options.push(pid);
    markDirty();
    renderTemplateList();
    renderEditorForm();
    renderTelemetry();
  });

  document.getElementById('btn-tpl-new').addEventListener('click', () => {
    const id = `custom_build_${Date.now().toString(36)}`;
    const required = {};
    for (const slot of DISPLAY_REQUIRED_SLOTS) {
      const list = getPartsForSlot(slot.key);
      if (list[0]) required[slot.key] = list[0].id;
    }
    const newTpl = {
      id,
      group: 'custom',
      name: 'NEW CUSTOM BUILD',
      desc: 'Created in Garage Studio',
      chassisId: 'suv_4dr',
      quality: 'STANDARD',
      colorIdx: 1,
      required,
      options: [],
    };
    templates.push(newTpl);
    selectedId = id;
    previewQuality = 'STANDARD';
    qualitySel.value = 'STANDARD';
    markDirty();
    renderAll();
  });

  document.getElementById('btn-tpl-clone').addEventListener('click', () => {
    const cur = getSelected();
    if (!cur) return;
    const id = `${cur.id}_copy_${Date.now().toString(36).slice(-4)}`;
    const copy = {
      ...cur,
      id,
      group: 'custom',
      name: `${cur.name} (Copy)`,
      required: { ...(cur.required || {}) },
      options: [...(cur.options || [])],
    };
    delete copy.role; // a copy is a custom build, not one of the chassis' two shipped ones
    templates.push(copy);
    selectedId = id;
    markDirty();
    renderAll();
  });

  document.getElementById('btn-tpl-delete').addEventListener('click', () => {
    const cur = getSelected();
    if (!cur) return;
    if (cur.group !== 'custom') {
      showToast('Built-in templates cannot be deleted (edit or clone them instead).', true);
      return;
    }
    templates = templates.filter((t) => t.id !== cur.id);
    selectedId = templates[0] ? templates[0].id : null;
    markDirty();
    renderAll();
  });

  document.getElementById('btn-tpl-save').addEventListener('click', async () => {
    try {
      setStatus('Saving templates...');
      const resp = await fetch('/api/templates', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ templates }),
      });
      const data = await resp.json();
      if (!resp.ok || !data.ok) {
        throw new Error(data.error || `HTTP ${resp.status}`);
      }
      dirty = false;
      const warnings = Array.isArray(data.warnings) ? data.warnings : [];
      setStatus(`Saved ${data.count} templates${warnings.length ? ` (${warnings.length} legality warning${warnings.length > 1 ? 's' : ''})` : ''}`);
      if (warnings.length) {
        showToast(`Saved, but these shipped builds are not legal: ${warnings.join(' | ')}`, true);
      } else {
        showToast(`Saved ${data.count} templates to public/data/vehicle-templates.json`);
      }
    } catch (err) {
      setStatus('Save failed');
      showToast(`Template save failed: ${err.message}`, true);
    }
  });

  async function loadFromServer() {
    populateChassisOptions();
    populateOptionalDropdown();
    const resp = await fetch('/api/templates', { cache: 'no-cache' });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const data = await resp.json();
    templates = Array.isArray(data.templates) ? data.templates : [];
    if (!selectedId || !templates.some((t) => t.id === selectedId)) {
      selectedId = templates[0] ? templates[0].id : null;
    }
    const sel = getSelected();
    if (sel && sel.quality) {
      previewQuality = sel.quality;
      qualitySel.value = previewQuality;
    }
    dirty = false;
    renderAll();
  }

  function refreshCatalog() {
    populateChassisOptions();
    populateOptionalDropdown();
    renderAll();
  }

  return {
    loadFromServer,
    refreshCatalog,
    isDirty: () => dirty,
  };
}
