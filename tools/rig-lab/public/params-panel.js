// Rig parameter readout: one row per parameter with its current value, an override slider, the
// part-derived value and a reset button. Rows are built once and updated in place, so a slider
// keeps its drag while the rest of the page re-renders.

import { PARAM_GROUPS } from './rig-params.mjs';

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

export function initParamsPanel({ root, derivedRoot, resetAll, state, onHoverParam }) {
  const rows = new Map();
  root.innerHTML = '';
  for (const g of PARAM_GROUPS) {
    const params = state.derived.params.filter((p) => p.group === g.id);
    if (!params.length) continue;
    const group = document.createElement('div');
    group.className = 'pgroup';
    group.innerHTML = `<div class="pgroup-title">${esc(g.label)}</div>`;
    for (const p of params) {
      const row = document.createElement('div');
      row.className = 'prow';
      if (p.help) row.title = p.help;
      row.innerHTML = `
        <span class="plabel">${esc(p.label)}${p.unit ? ` <small style="color:var(--muted)">${esc(p.unit)}</small>` : ''}</span>
        <span class="pvalue"></span>
        <button class="preset" title="Reset to the part value">↺</button>
        <input type="range">
        <span class="pbase"></span>`;
      const input = row.querySelector('input');
      const reset = row.querySelector('.preset');
      input.step = String(p.step);
      input.addEventListener('input', () => state.setOverride(p.key, Number(input.value)));
      reset.addEventListener('click', () => state.clearOverride(p.key));
      row.addEventListener('mouseenter', () => onHoverParam?.(p.key));
      row.addEventListener('mouseleave', () => onHoverParam?.(null));
      group.appendChild(row);
      rows.set(p.key, { row, input, reset, value: row.querySelector('.pvalue'), base: row.querySelector('.pbase') });
    }
    root.appendChild(group);
  }

  resetAll.addEventListener('click', () => state.clearOverrides());

  function update() {
    const d = state.derived;
    for (const p of d.params) {
      const r = rows.get(p.key);
      if (!r) continue;
      const [lo, hi] = p.range(p.base);
      const min = Math.min(lo, p.value, p.base);
      const max = Math.max(hi, p.value, p.base);
      r.input.min = String(min);
      r.input.max = String(max);
      if (document.activeElement !== r.input) r.input.value = String(p.value);
      r.value.textContent = p.fmt(p.value);
      r.row.classList.toggle('over', p.overridden);
      r.reset.disabled = !p.overridden;
      r.base.textContent = p.overridden ? `override · parts give ${p.fmt(p.base)}` : 'from parts';
    }
    resetAll.disabled = !state.hasOverrides();
    derivedRoot.innerHTML = d.derived
      .map((x) => `<div class="drow${x.warn ? ' warn' : ''}"${x.help ? ` title="${esc(x.help)}"` : ''}><span>${esc(x.label)}</span><span>${esc(x.value)}</span></div>`)
      .join('');
  }

  state.onChange(update);
  update();
  return { update };
}
