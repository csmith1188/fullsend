// Part Browser & Live Module File Editor for Garage Studio

import {
  QUALITIES,
  getRainforestPrice,
  getFaceSpaceSellPrice,
  getAdjustedEffects,
} from '/shared/parts-data.js';
import { DISPLAY_SLOTS } from '/shared/part-order.js';
import {
  PART_CATEGORIES,
  SLOT_TO_CATEGORY,
  EFFECT_KEYS,
} from '/shared/parts-registry.js';
import { MECH_FIELDS, MECH_FIELD_NAMES, formatMechTokens, validateMechBlock } from '/shared/sim/mech-profile.js';

const STACK_LABEL = { multiply: 'x', add: '+', max: 'max' };

/** Intrinsic declaration as editable text: '' (none), 'true' (every drawback) or 'lift, handling'. */
function intrinsicToText(intrinsic) {
  if (intrinsic === true) return 'true';
  if (Array.isArray(intrinsic)) return intrinsic.join(', ');
  return '';
}

function intrinsicFromText(text) {
  const t = String(text || '').trim();
  if (!t) return null;
  if (t.toLowerCase() === 'true') return true;
  const list = t.split(',').map((s) => s.trim()).filter(Boolean);
  return list.length ? list : null;
}

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function fmtStatCell(val) {
  const n = Number(val || 0);
  if (n > 0) return `<td class="num pos">+${n}</td>`;
  if (n < 0) return `<td class="num neg">${n}</td>`;
  return `<td class="num zero">0</td>`;
}

export function initPartBrowser({ showToast, setStatus, onPartsChanged }) {
  let parts = [];
  let selectedId = null;
  let activeCategory = 'ALL';
  let searchText = '';
  let isCreatingNew = false;

  const countEl = document.getElementById('parts-count');
  const searchEl = document.getElementById('part-search');
  const catTabsEl = document.getElementById('part-category-tabs');
  const tableBodyEl = document.getElementById('parts-table-body');
  const inspectorTitleEl = document.getElementById('part-inspector-title');
  const fileBadgeEl = document.getElementById('part-file-badge');
  const inspectorBodyEl = document.getElementById('part-inspector-body');
  const saveBtn = document.getElementById('btn-part-save');

  function getSelectedPart() {
    return parts.find((p) => p.id === selectedId) || null;
  }

  function renderCategoryTabs() {
    const cats = ['ALL', ...PART_CATEGORIES];
    catTabsEl.innerHTML = cats
      .map((c) => `<button class="cat-tab ${activeCategory === c ? 'active' : ''}" data-cat="${esc(c)}">${esc(c)}</button>`)
      .join('');
    catTabsEl.querySelectorAll('.cat-tab').forEach((btn) => {
      btn.addEventListener('click', () => {
        activeCategory = btn.dataset.cat;
        renderCategoryTabs();
        renderTable();
      });
    });
  }

  function renderTable() {
    const q = searchText.trim().toLowerCase();
    const filtered = parts.filter((p) => {
      if (activeCategory !== 'ALL' && p.category !== activeCategory) return false;
      if (!q) return true;
      return (
        p.id.toLowerCase().includes(q) ||
        p.name.toLowerCase().includes(q) ||
        p.slot.toLowerCase().includes(q) ||
        p.category.toLowerCase().includes(q)
      );
    });

    countEl.textContent = `${filtered.length}/${parts.length}`;

    tableBodyEl.innerHTML = filtered
      .map((p) => {
        const eff = p.effects || {};
        const hookCount = (p.simHooks ? p.simHooks.length : 0) + (p.cosmeticHooks ? p.cosmeticHooks.length : 0);
        const hookBadge = hookCount > 0 ? `<span class="badge badge-hook">${hookCount} hook${hookCount > 1 ? 's' : ''}</span>` : '';
        return `
          <tr data-part-id="${esc(p.id)}" class="${!isCreatingNew && p.id === selectedId ? 'selected' : ''}">
            <td><code>${esc(p.id)}</code></td>
            <td><strong>${esc(p.name)}</strong></td>
            <td>${esc(p.slot)}</td>
            <td class="num">$${p.baseCost}</td>
            <td class="num">${p.weight}</td>
            <td class="num">${p.complexity}</td>
            ${fmtStatCell(eff.handling)}
            ${fmtStatCell(eff.lift)}
            ${fmtStatCell(eff.power)}
            ${fmtStatCell(eff.torque)}
            ${fmtStatCell(eff.wearArmor)}
            ${fmtStatCell(eff.impactArmor)}
            <td class="mech-cell">${esc(p.mech ? formatMechTokens(p.mech, 1, 2).join(' • ') : '')}</td>
            <td>${hookBadge}</td>
          </tr>`;
      })
      .join('');

    tableBodyEl.querySelectorAll('tr[data-part-id]').forEach((row) => {
      row.addEventListener('click', () => {
        isCreatingNew = false;
        selectedId = row.dataset.partId;
        renderTable();
        renderInspector();
      });
    });
  }

  function renderInspector() {
    const part = isCreatingNew
      ? {
          id: '',
          name: '',
          slot: 'options',
          category: 'options',
          required: false,
          baseCost: 400,
          weight: 50,
          complexity: 1,
          effects: {},
          meta: {},
          featureLabels: [],
          capabilities: {},
          hasHooks: false,
          simHooks: [],
          cosmeticHooks: [],
          hooksSource: null,
          modulePath: 'parts/options/<id>.js',
        }
      : getSelectedPart();

    if (!part) {
      inspectorTitleEl.textContent = 'Part Inspector';
      fileBadgeEl.textContent = '—';
      inspectorBodyEl.innerHTML = '<div class="hint-text">Click any part row to edit its module file.</div>';
      return;
    }

    inspectorTitleEl.textContent = isCreatingNew ? 'Create New Part Module' : `Edit: ${part.name}`;
    fileBadgeEl.textContent = part.modulePath || `parts/${part.category}/${part.id}.js`;
    saveBtn.textContent = isCreatingNew ? 'Create Part Module File' : 'Save Part Module File';

    const eff = part.effects || {};
    const meta = part.meta || {};
    const rfLow = getRainforestPrice(part.baseCost, 'LOW');
    const rfStd = getRainforestPrice(part.baseCost, 'STANDARD');
    const rfHigh = getRainforestPrice(part.baseCost, 'HIGH');
    const fsStd = getFaceSpaceSellPrice(part.id, 'STANDARD', false);

    // Same rules as the game: intrinsic drawbacks do not scale; mech benefits scale with quality.
    const adjHigh = getAdjustedEffects(eff, 'HIGH', part.intrinsic ?? null);
    const adjLow = getAdjustedEffects(eff, 'LOW', part.intrinsic ?? null);
    const mechHigh = part.mech ? formatMechTokens(part.mech, QUALITIES.HIGH.posMult, 8) : [];
    const mechLow = part.mech ? formatMechTokens(part.mech, QUALITIES.LOW.posMult, 8) : [];
    const mech = part.mech || {};

    inspectorBodyEl.innerHTML = `
      <section class="card">
        <div class="card-title">Identity &amp; Pricing</div>
        <div class="form-grid-2">
          <label class="field">
            <span>Part ID ${isCreatingNew ? '(lowercase_snake)' : '(fixed)'}</span>
            <input id="pe-id" type="text" value="${esc(part.id)}" ${isCreatingNew ? '' : 'readonly'} />
          </label>
          <label class="field">
            <span>Display Name</span>
            <input id="pe-name" type="text" value="${esc(part.name)}" />
          </label>
          <label class="field">
            <span>Slot</span>
            <select id="pe-slot">
              ${DISPLAY_SLOTS.map(
                (s) => `<option value="${esc(s.key)}" ${s.key === part.slot ? 'selected' : ''}>${esc(s.key)} (${esc(s.label)})</option>`
              ).join('')}
            </select>
          </label>
          <label class="field">
            <span>Category Folder</span>
            <select id="pe-category">
              ${PART_CATEGORIES.map(
                (c) => `<option value="${esc(c)}" ${c === part.category ? 'selected' : ''}>${esc(c)}</option>`
              ).join('')}
            </select>
          </label>
          <label class="field">
            <span>Base Cost ($)</span>
            <input id="pe-cost" type="number" min="0" step="10" value="${part.baseCost}" />
          </label>
          <label class="field">
            <span>Weight (lbs)</span>
            <input id="pe-weight" type="number" min="0" step="5" value="${part.weight}" />
          </label>
          <label class="field">
            <span>Complexity (0..3)</span>
            <input id="pe-complexity" type="number" min="0" max="3" step="1" value="${part.complexity}" />
          </label>
          <label class="field">
            <span>Feature Labels (comma-sep)</span>
            <input id="pe-labels" type="text" value="${esc((part.featureLabels || []).join(', '))}" placeholder="e.g. WIDE LED BEAM" />
          </label>
        </div>
      </section>

      <section class="card">
        <div class="card-title">Stat Modifiers (Effects)</div>
        <div class="form-grid-3">
          ${EFFECT_KEYS.map(
            (k) => `
            <label class="field">
              <span>${esc(k)}</span>
              <input id="pe-eff-${esc(k)}" type="number" step="0.5" value="${eff[k] ?? 0}" />
            </label>`
          ).join('')}
        </div>
      </section>

      <section class="card">
        <div class="card-title">Intrinsic Drawbacks</div>
        <label class="field">
          <span>Blank = none, <code>true</code> = every negative effect, or a list (e.g. <code>lift, handling</code>). Intrinsic drawbacks are the same at every quality.</span>
          <input id="pe-intrinsic" type="text" value="${esc(intrinsicToText(part.intrinsic))}" placeholder="(none)" />
        </label>
      </section>

      <section class="card">
        <div class="card-title">Mechanical Profile (physics v5)</div>
        <div class="hint-text" style="margin-bottom:6px">What the part does to the machine. Blank = neutral. Benefits scale with quality; drawbacks and tradeoff fields (no better direction) do not. Totals stack as shown and are clamped to the range.</div>
        <div class="form-grid-3">
          ${MECH_FIELD_NAMES.map((f) => {
            const d = MECH_FIELDS[f];
            const step = d.max - d.min > 4 ? 1 : 0.01;
            const dir = d.better ? `${d.better} is better` : 'tradeoff';
            return `
            <label class="field" title="${esc(`${d.label}: neutral ${d.neutral}, range ${d.min}..${d.max}, stacks ${d.stack}, ${dir}`)}">
              <span>${esc(f)} <small>(${esc(STACK_LABEL[d.stack] || d.stack)} ${d.min}..${d.max})</small></span>
              <input id="pe-mech-${esc(f)}" type="number" step="${step}" min="${d.min}" max="${d.max}" value="${mech[f] ?? ''}" placeholder="${d.neutral}" />
            </label>`;
          }).join('')}
        </div>
      </section>

      <section class="card">
        <div class="card-title">Slot Metadata (Optional)</div>
        <div class="form-grid-3">
          <label class="field">
            <span>transmissionMode</span>
            <select id="pe-trans-mode">
              <option value="" ${!meta.transmissionMode ? 'selected' : ''}>—</option>
              <option value="AUTO" ${meta.transmissionMode === 'AUTO' ? 'selected' : ''}>AUTO</option>
              <option value="MANUAL" ${meta.transmissionMode === 'MANUAL' ? 'selected' : ''}>MANUAL</option>
            </select>
          </label>
          <label class="field">
            <span>maxGears</span>
            <input id="pe-max-gears" type="number" min="1" max="8" value="${meta.maxGears ?? ''}" placeholder="4 or 5" />
          </label>
          <label class="field">
            <span>drivetrainMode</span>
            <select id="pe-drive-mode">
              <option value="" ${!meta.drivetrainMode ? 'selected' : ''}>—</option>
              <option value="FWD" ${meta.drivetrainMode === 'FWD' ? 'selected' : ''}>FWD</option>
              <option value="RWD" ${meta.drivetrainMode === 'RWD' ? 'selected' : ''}>RWD</option>
              <option value="AWD" ${meta.drivetrainMode === 'AWD' ? 'selected' : ''}>AWD</option>
              <option value="4WD" ${meta.drivetrainMode === '4WD' ? 'selected' : ''}>4WD</option>
              <option value="SELECT_4WD" ${meta.drivetrainMode === 'SELECT_4WD' ? 'selected' : ''}>SELECT_4WD</option>
            </select>
          </label>
        </div>
      </section>

      <section class="card">
        <div class="card-title">Economy &amp; Quality Impact Preview</div>
        <div class="kpi-grid">
          <div class="kpi-box">
            <div class="kpi-label">Rainforest Retail (LOW/STD/HIGH)</div>
            <div class="kpi-val" style="font-size:12px">$${rfLow} / $${rfStd} / $${rfHigh}</div>
          </div>
          <div class="kpi-box">
            <div class="kpi-label">FaceSpace Sell (STD)</div>
            <div class="kpi-val" style="font-size:12px">$${fsStd}</div>
          </div>
        </div>
        <div class="hint-text" style="margin-top:8px">
          <strong>LOW quality:</strong> ${esc(JSON.stringify(adjLow))}${mechLow.length ? ` • ${esc(mechLow.join(', '))}` : ''}<br />
          <strong>HIGH quality:</strong> ${esc(JSON.stringify(adjHigh))}${mechHigh.length ? ` • ${esc(mechHigh.join(', '))}` : ''}
        </div>
      </section>

      <section class="card">
        <div class="card-title">Plugin Hooks (${part.hasHooks ? 'Attached — Preserved on Save' : 'None'})</div>
        ${
          part.hasHooks
            ? `<div class="chips-wrap" style="margin-bottom:8px">
                ${(part.simHooks || []).map((h) => `<span class="badge badge-hook">sim:${esc(h)}</span>`).join('')}
                ${(part.cosmeticHooks || []).map((h) => `<span class="badge badge-ok">cosmetic:${esc(h)}</span>`).join('')}
               </div>
               <pre class="code-preview">${esc(part.hooksSource || '// Custom hooks block')}</pre>`
            : '<div class="hint-text">Pure stat-based part module (no custom hooks).</div>'
        }
      </section>
    `;

    // Auto-sync category when slot changes on new part
    const slotEl = document.getElementById('pe-slot');
    const catEl = document.getElementById('pe-category');
    slotEl.addEventListener('change', () => {
      const mapped = SLOT_TO_CATEGORY[slotEl.value];
      if (mapped) catEl.value = mapped;
    });
  }

  function readInspectorForm() {
    const id = document.getElementById('pe-id').value.trim().toLowerCase();
    const name = document.getElementById('pe-name').value.trim();
    const slot = document.getElementById('pe-slot').value;
    const category = document.getElementById('pe-category').value;
    const baseCost = Number(document.getElementById('pe-cost').value);
    const weight = Number(document.getElementById('pe-weight').value);
    const complexity = Number(document.getElementById('pe-complexity').value);
    const featureLabels = document
      .getElementById('pe-labels')
      .value.split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    const effects = {};
    for (const k of EFFECT_KEYS) {
      const v = Number(document.getElementById(`pe-eff-${k}`).value);
      if (Number.isFinite(v) && v !== 0) effects[k] = v;
    }

    const meta = {};
    const tm = document.getElementById('pe-trans-mode').value;
    const mg = document.getElementById('pe-max-gears').value.trim();
    const dm = document.getElementById('pe-drive-mode').value;
    if (tm) meta.transmissionMode = tm;
    if (mg !== '') meta.maxGears = Number(mg);
    if (dm) meta.drivetrainMode = dm;

    const mech = {};
    for (const f of MECH_FIELD_NAMES) {
      const raw = document.getElementById(`pe-mech-${f}`).value.trim();
      if (raw === '') continue;
      const v = Number(raw);
      if (Number.isFinite(v) && v !== MECH_FIELDS[f].neutral) mech[f] = v;
    }
    const mechCheck = validateMechBlock(mech, id || 'new part');
    if (!mechCheck.ok) throw new Error(mechCheck.errors.join('; '));
    const intrinsic = intrinsicFromText(document.getElementById('pe-intrinsic').value);

    const existing = getSelectedPart();
    return {
      id,
      name,
      slot,
      category,
      required: slot !== 'options' && slot !== 'tool', // options and tools are never required
      baseCost,
      weight,
      complexity,
      effects,
      intrinsic,
      mech: Object.keys(mech).length ? mech : null,
      meta,
      featureLabels,
      capabilities: existing && !isCreatingNew ? existing.capabilities || {} : {},
      requirements: existing && !isCreatingNew ? existing.requirements || null : null,
    };
  }

  searchEl.addEventListener('input', () => {
    searchText = searchEl.value;
    renderTable();
  });

  document.getElementById('btn-part-new').addEventListener('click', () => {
    isCreatingNew = true;
    renderTable();
    renderInspector();
  });

  saveBtn.addEventListener('click', async () => {
    try {
      const payload = readInspectorForm();
      setStatus(isCreatingNew ? `Creating ${payload.id}.js...` : `Saving ${payload.id}.js...`);
      const url = isCreatingNew ? '/api/parts' : `/api/parts/${encodeURIComponent(payload.id)}`;
      const method = isCreatingNew ? 'POST' : 'PUT';
      const resp = await fetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await resp.json();
      if (!resp.ok || !data.ok) {
        throw new Error(data.error || `HTTP ${resp.status}`);
      }
      isCreatingNew = false;
      selectedId = data.part.id;
      await loadFromServer();
      if (onPartsChanged) await onPartsChanged();
      setStatus(`Saved ${data.part.modulePath}`);
      showToast(`Saved part module: public/src/${data.part.modulePath}`);
    } catch (err) {
      setStatus('Part save failed');
      showToast(`Part save failed: ${err.message}`, true);
    }
  });

  async function loadFromServer() {
    const resp = await fetch('/api/parts', { cache: 'no-cache' });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const data = await resp.json();
    parts = Array.isArray(data.parts) ? data.parts : [];
    if (!isCreatingNew && (!selectedId || !parts.some((p) => p.id === selectedId))) {
      selectedId = parts[0] ? parts[0].id : null;
    }
    renderCategoryTabs();
    renderTable();
    renderInspector();
  }

  return {
    loadFromServer,
  };
}
