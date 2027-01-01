// Shared doodad binding inspector: gate, who, output, conditions, action.

import {
  actionsForKind,
  CAMERA_EASINGS,
  ensureMapDoodads,
  WEATHER_IDS,
} from '/shared/doodads.js';
import { GATE_CONDITION_FIELDS, GATE_CONDITION_OPS, GATE_OUTPUTS, GATE_WHO } from '/shared/trigger-gates.js';

const $ = (id) => document.getElementById(id);

const WHO_LABEL = {
  p1: 'Player 1',
  p2: 'Player 2',
  anyPlayer: 'Any player',
  bots: 'Bots',
  anyone: 'Anyone',
};
const OUTPUT_LABEL = { enter: 'Enter', exit: 'Exit', continuous: 'Continuous' };
const FIELD_LABEL = {
  lap: 'Current lap',
  raceTime: 'Race time',
  integrity: 'Integrity',
  airborneHeight: 'Airborne height',
};
const OP_LABEL = { gt: '>', lt: '<', eq: '=' };
const ACTION_LABEL = {
  transitionTo: 'Transition to',
  transitionFrom: 'Transition from',
  viewFrom: 'View from',
  stopViewing: 'Stop viewing',
  snapshot: 'Snapshot',
  turnOn: 'Turn on',
  turnOff: 'Turn off',
  toggle: 'Toggle',
  play: 'Play',
  stop: 'Stop',
  loopOn: 'Loop on',
  loopOff: 'Loop off',
  toggleLoop: 'Toggle loop',
  setWeather: 'Set weather',
};

export function createDoodadPanel(deps) {
  const { state, captureSnapshot, pushUndo, getTarget, getTargets } = deps;

  function target() {
    return getTarget ? getTarget() : null;
  }

  function targets() {
    if (getTargets) return getTargets().filter(Boolean);
    const t = target();
    return t ? [t] : [];
  }

  function gates() {
    return (state.mapDef && state.mapDef.triggerGates) || [];
  }

  function render() {
    const hosts = [
      $('doodad-bindings'),
      $('doodad-bindings-camera'),
      $('doodad-bindings-weather'),
      $('doodad-bindings-structure'),
    ].filter(Boolean);
    if (!hosts.length) return;
    hosts.forEach((h) => {
      h.innerHTML = '';
    });
    const mode = state.mode;
    const byKind = new Map();
    for (const t of targets()) byKind.set(t.kind, t);

    const fillHost = (host, t, emptyHint) => {
      if (!host) return;
      if (!t || !t.item) {
        host.innerHTML = `<p class="hint">${emptyHint}</p>`;
        return;
      }
      const actions = actionsForKind(t.kind);
      if (!actions.length) {
        host.innerHTML = '<p class="hint">This doodad has no trigger actions yet.</p>';
        return;
      }
      if (!Array.isArray(t.item.bindings)) t.item.bindings = [];
      t.item.bindings.forEach((b, idx) => {
        host.appendChild(bindingCard(t, b, idx, actions));
      });
      if (!gates().length) {
        const hint = document.createElement('p');
        hint.className = 'hint';
        hint.textContent = 'Draw a trigger gate first, then add a binding.';
        host.appendChild(hint);
        return;
      }
      const add = document.createElement('button');
      add.className = 'btn btn-sm btn-full';
      add.textContent = '+ Add trigger binding';
      add.addEventListener('click', () => {
        if (!gates().length) return;
        const before = captureSnapshot(['mapDef']);
        t.item.bindings.push({
          gateId: gates()[0].id,
          who: 'anyone',
          output: 'enter',
          conditions: [],
          action: actions[0],
          settings: actions[0] === 'setWeather' ? { weather: 'clear' } : { easing: 'easeInOut', duration: 1.2 },
        });
        pushUndo(before);
        state.dirty = true;
        render();
      });
      host.appendChild(add);
    };

    const propsTarget = byKind.get('lightPost') || byKind.get('soundEmitter') || byKind.get('flagPole') || byKind.get('dummyCar')
      || byKind.get('poiZone');
    fillHost($('doodad-bindings'), propsTarget, 'Select a doodad to edit its trigger bindings.');
    fillHost(
      $('doodad-bindings-camera'),
      byKind.get('camera'),
      mode === 'cutcam' ? 'Select a doodad to edit its trigger bindings.' : '',
    );
    if (state.weatherDoodadOpen) {
      fillHost($('doodad-bindings-weather'), byKind.get('weather'), 'Select a doodad to edit its trigger bindings.');
    }
    fillHost(
      $('doodad-bindings-structure'),
      byKind.get('structure'),
      mode === 'structure' ? 'Select a doodad to edit its trigger bindings.' : '',
    );
  }

  function bindingCard(t, b, idx, actions) {
    const card = document.createElement('div');
    card.className = 'binding-card';
    const gateOpts = gates().map((g) => `<option value="${g.id}" ${g.id === b.gateId ? 'selected' : ''}>${g.name || g.id}</option>`).join('');
    const whoOpts = GATE_WHO.map((w) => `<option value="${w}" ${w === b.who ? 'selected' : ''}>${WHO_LABEL[w]}</option>`).join('');
    const outOpts = GATE_OUTPUTS.map((o) => `<option value="${o}" ${o === b.output ? 'selected' : ''}>${OUTPUT_LABEL[o]}</option>`).join('');
    const actOpts = actions.map((a) => `<option value="${a}" ${a === b.action ? 'selected' : ''}>${ACTION_LABEL[a] || a}</option>`).join('');
    card.innerHTML = `
      <div class="field-row"><label>Gate</label><select data-k="gateId">${gateOpts || '<option value="">No gates</option>'}</select></div>
      <div class="field-2col">
        <div class="field-row"><label>Who</label><select data-k="who">${whoOpts}</select></div>
        <div class="field-row"><label>Output</label><select data-k="output">${outOpts}</select></div>
      </div>
      <div class="field-row"><label>Action</label><select data-k="action">${actOpts}</select></div>
      <div class="binding-settings"></div>
      <div class="binding-conds"></div>
      <div class="btn-row">
        <button type="button" class="btn btn-sm" data-add-cond>+ Condition</button>
        <button type="button" class="btn btn-sm btn-danger" data-del-bind>Remove</button>
      </div>
    `;
    const settingsHost = card.querySelector('.binding-settings');
    fillSettings(settingsHost, t, b);
    const condHost = card.querySelector('.binding-conds');
    (b.conditions || []).forEach((c, ci) => condHost.appendChild(condRow(t, idx, c, ci)));

    card.querySelectorAll('select[data-k]').forEach((sel) => {
      sel.addEventListener('change', () => mutate(t, idx, (bind) => {
        bind[sel.dataset.k] = sel.value;
        if (sel.dataset.k === 'action') {
          bind.settings = bind.action === 'setWeather'
            ? { weather: 'clear' }
            : { easing: 'easeInOut', duration: 1.2 };
        }
      }));
    });
    card.querySelector('[data-add-cond]').addEventListener('click', () => mutate(t, idx, (bind) => {
      if (!Array.isArray(bind.conditions)) bind.conditions = [];
      bind.conditions.push({ field: 'integrity', op: 'lt', value: 50 });
    }));
    card.querySelector('[data-del-bind]').addEventListener('click', () => {
      const before = captureSnapshot(['mapDef']);
      t.item.bindings.splice(idx, 1);
      pushUndo(before);
      state.dirty = true;
      render();
    });
    return card;
  }

  function fillSettings(host, t, b) {
    const kind = t.kind;
    host.innerHTML = '';
    if (kind === 'camera' && (b.action === 'transitionTo' || b.action === 'transitionFrom')) {
      const easing = (b.settings && b.settings.easing) || 'easeInOut';
      const duration = (b.settings && b.settings.duration) != null ? b.settings.duration : 1.2;
      host.innerHTML = `
        <div class="field-2col">
          <div class="field-row"><label>Easing</label>
            <select data-s="easing">${CAMERA_EASINGS.map((e) => `<option value="${e}" ${e === easing ? 'selected' : ''}>${e}</option>`).join('')}</select>
          </div>
          <div class="field-row"><label>Duration (s)</label>
            <input data-s="duration" type="number" min="0" max="20" step="0.1" value="${duration}" />
          </div>
        </div>`;
      host.querySelector('[data-s="easing"]').addEventListener('change', (e) => {
        mutate(t, indexOfBinding(t, b), (bind) => {
          bind.settings = { ...(bind.settings || {}), easing: e.target.value };
        });
      });
      host.querySelector('[data-s="duration"]').addEventListener('change', (e) => {
        mutate(t, indexOfBinding(t, b), (bind) => {
          bind.settings = { ...(bind.settings || {}), duration: Number(e.target.value) };
        });
      });
    }
    if (kind === 'weather') {
      const weather = (b.settings && b.settings.weather) || 'clear';
      host.innerHTML = `<div class="field-row"><label>Weather</label>
        <select data-s="weather">${WEATHER_IDS.map((w) => `<option value="${w}" ${w === weather ? 'selected' : ''}>${w}</option>`).join('')}</select>
      </div>`;
      host.querySelector('[data-s="weather"]').addEventListener('change', (e) => {
        mutate(t, indexOfBinding(t, b), (bind) => {
          bind.settings = { weather: e.target.value };
        });
      });
    }
  }

  function condRow(t, bindIdx, c, ci) {
    const row = document.createElement('div');
    row.className = 'field-2col';
    row.innerHTML = `
      <div class="field-row"><label>If</label>
        <select data-c="field">${GATE_CONDITION_FIELDS.map((f) => `<option value="${f}" ${f === c.field ? 'selected' : ''}>${FIELD_LABEL[f]}</option>`).join('')}</select>
      </div>
      <div class="field-row"><label>Compare</label>
        <div style="display:flex;gap:4px">
          <select data-c="op">${GATE_CONDITION_OPS.map((o) => `<option value="${o}" ${o === c.op ? 'selected' : ''}>${OP_LABEL[o]}</option>`).join('')}</select>
          <input data-c="value" type="number" step="0.1" value="${c.value}" />
          <button type="button" class="btn btn-sm" data-del-cond>×</button>
        </div>
      </div>`;
    row.querySelectorAll('[data-c]').forEach((el) => {
      el.addEventListener('change', () => mutate(t, bindIdx, (bind) => {
        const cond = bind.conditions[ci];
        cond[el.dataset.c] = el.dataset.c === 'value' ? Number(el.value) : el.value;
      }));
    });
    row.querySelector('[data-del-cond]').addEventListener('click', () => mutate(t, bindIdx, (bind) => {
      bind.conditions.splice(ci, 1);
    }));
    return row;
  }

  function indexOfBinding(t, b) {
    return t.item.bindings.indexOf(b);
  }

  function mutate(t, idx, fn) {
    if (!t || !t.item || !t.item.bindings || !t.item.bindings[idx]) return;
    const before = captureSnapshot(['mapDef']);
    fn(t.item.bindings[idx]);
    ensureMapDoodads(state.mapDef);
    pushUndo(before);
    state.dirty = true;
    render();
  }

  return { render };
}
