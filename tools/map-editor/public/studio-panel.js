// Studio mode's right sidebar: every gate and doodad on the map in one list. Clicking a row
// selects the item, opens its tool on the left (where its trigger bindings are) and brings
// it into view.

import { getPoiPlace } from '/shared/world-pois.js';

const $ = (id) => document.getElementById(id);

const GROUPS = [
  { kind: 'camera', key: 'cameras', label: 'Cameras' },
  { kind: 'lightpost', key: 'lightPosts', label: 'Light Posts' },
  { kind: 'soundemitter', key: 'soundEmitters', label: 'Sound Emitters' },
  { kind: 'flagpole', key: 'flagPoles', label: 'Flag Poles' },
  { kind: 'dummycar', key: 'dummyCars', label: 'Dummy Cars' },
  { kind: 'structure', key: 'structures', label: 'Structures' },
  { kind: 'poizone', key: 'poiZones', label: 'POI Zones', name: (z) => getPoiPlace(z.place).name },
];

/** @param {{ state, selectedIndex(kind), onPick(kind, idx), onNewGate() }} deps */
export function createStudioPanel({ state, selectedIndex, onPick, onNewGate }) {
  let shown = null;

  function usesOfGate(gateId) {
    const def = state.mapDef;
    const items = [...GROUPS.flatMap((g) => def[g.key] || []), def.weatherController];
    return items.reduce((n, it) => n + ((it && it.bindings) || []).filter((b) => b.gateId === gateId).length, 0);
  }

  function row(kind, idx, name, count) {
    return { kind, idx, name, count, selected: selectedIndex(kind) === idx };
  }

  function button(r) {
    const btn = document.createElement('button');
    btn.className = 'outline-row';
    btn.classList.toggle('active', r.selected);
    btn.dataset.kind = r.kind;
    const name = document.createElement('span');
    name.textContent = r.name;
    btn.appendChild(name);
    if (r.count) {
      const badge = document.createElement('span');
      badge.className = 'outline-count';
      badge.textContent = `${r.count} trigger${r.count === 1 ? '' : 's'}`;
      btn.appendChild(badge);
    }
    btn.addEventListener('click', () => onPick(r.kind, r.idx));
    return btn;
  }

  /** Cheap to call on every redraw: the DOM only changes when the list does. */
  function sync() {
    if (state.uiMode !== 'studio' || !state.mapDef) return;
    const gates = (state.mapDef.triggerGates || []).map((g, i) => row('gate', i, g.name || g.id, usesOfGate(g.id)));
    const groups = GROUPS.map((g) => ({
      label: g.label,
      rows: (state.mapDef[g.key] || []).map((it, i) => row(g.kind, i, (g.name ? g.name(it) : it.id) || `${g.label.slice(0, -1)} ${i + 1}`, (it.bindings || []).length)),
    })).filter((g) => g.rows.length);
    const signature = JSON.stringify([gates, groups]);
    if (signature === shown) return;
    shown = signature;

    $('studio-gate-count').textContent = String(gates.length);
    $('studio-gate-list').replaceChildren(...gates.map(button));
    $('studio-gate-empty').classList.toggle('hidden', gates.length > 0);

    $('studio-doodad-count').textContent = String(groups.reduce((n, g) => n + g.rows.length, 0));
    $('studio-doodad-list').replaceChildren(...groups.flatMap((g) => {
      const head = document.createElement('div');
      head.className = 'outline-group';
      head.textContent = g.label;
      return [head, ...g.rows.map(button)];
    }));
    $('studio-doodad-empty').classList.toggle('hidden', groups.length > 0);
  }

  $('btn-studio-new-gate').addEventListener('click', onNewGate);
  return { sync };
}
