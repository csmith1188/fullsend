// Parts catalogue: every installable part grouped by slot, with icons and a tooltip that shows
// what the part is and what clicking it would do to the rig.
//   click         install (pushes the replaced part onto the slot's history)
//   click again   uninstall and put back the part it replaced
//   right-click   remove with no replacement

import { DISPLAY_SLOTS } from '/shared/part-order.js';

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

const EFFECT_LABELS = {
  handling: 'Handling', lift: 'Lift', power: 'Power', torque: 'Torque', wearArmor: 'Wear armour', impactArmor: 'Impact armour',
};

function iconUrl(def) {
  const icon = def.icon || `assets/parts/${def.id}.png`;
  return `/game-${icon}`;
}

function initials(name) {
  return String(name || '?').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase();
}

export function initCatalogue({ root, tooltip, state, mods, toast, onHoverSlot }) {
  const { parts } = mods;
  const slots = DISPLAY_SLOTS;
  const cardsById = new Map();
  const slotEls = new Map();

  root.innerHTML = '';
  for (const slot of slots) {
    const list = parts.getPartsForSlot(slot.key).filter((d) => !parts.isToolPart(d));
    if (!list.length) continue;
    const el = document.createElement('div');
    el.className = 'slot';
    el.innerHTML = `<div class="slot-head"><span class="slot-name">${esc(slot.label)}</span><span><span class="slot-prev"></span> <span class="slot-installed"></span></span></div><div class="slot-grid"></div>`;
    const grid = el.querySelector('.slot-grid');
    list.sort((a, b) => a.baseCost - b.baseCost);
    for (const def of list) {
      const card = document.createElement('div');
      card.className = 'part';
      card.dataset.id = def.id;
      const img = document.createElement('img');
      img.alt = '';
      img.src = iconUrl(def);
      img.onerror = () => {
        const fallback = document.createElement('div');
        fallback.className = 'noicon';
        fallback.textContent = initials(def.name);
        img.replaceWith(fallback);
      };
      card.appendChild(img);
      const name = document.createElement('div');
      name.className = 'pname';
      name.textContent = def.name;
      card.appendChild(name);
      const badge = document.createElement('div');
      badge.className = 'qbadge hidden';
      card.appendChild(badge);
      const prevBadge = document.createElement('div');
      prevBadge.className = 'pbadge hidden';
      prevBadge.textContent = 'PREV';
      card.appendChild(prevBadge);

      card.addEventListener('click', () => {
        const res = state.click(def.id);
        toast(res.message, !res.ok);
        showTooltip(def, card);
      });
      card.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        if (!state.isInstalled(def.id)) {
          toast('Right-click removes an installed part. This one is not installed.', true);
          return;
        }
        const res = state.remove(def.id);
        toast(res.message, !res.ok);
        showTooltip(def, card);
      });
      card.addEventListener('mouseenter', () => {
        showTooltip(def, card);
        onHoverSlot(def.slot, def.id);
      });
      card.addEventListener('mousemove', (e) => placeTooltip(e.clientX, e.clientY));
      card.addEventListener('mouseleave', () => {
        tooltip.classList.add('hidden');
        onHoverSlot(null, null);
      });
      grid.appendChild(card);
      cardsById.set(def.id, { card, def, badge, prevBadge });
    }
    root.appendChild(el);
    slotEls.set(slot.key, { el, slot });
  }

  let lastMouse = { x: 0, y: 0 };
  function placeTooltip(x, y) {
    lastMouse = { x, y };
    const pad = 16;
    const r = tooltip.getBoundingClientRect();
    let left = x + pad;
    let top = y + pad;
    if (left + r.width > window.innerWidth - 8) left = x - r.width - pad;
    if (top + r.height > window.innerHeight - 8) top = Math.max(8, window.innerHeight - r.height - 8);
    tooltip.style.left = `${left}px`;
    tooltip.style.top = `${top}px`;
  }

  function showTooltip(def, card) {
    const q = state.installQuality;
    const qd = parts.QUALITIES[q];
    const installed = state.installedIn(def.slot).find((p) => p.partId === def.id);
    const showQ = installed ? installed.quality : q;
    const adj = parts.getAdjustedEffects(def.effects, showQ, def.intrinsic);
    const chips = Object.entries(adj)
      .map(([k, v]) => `<span class="chip ${v > 0 ? 'pos' : 'neg'}">${esc(EFFECT_LABELS[k] || k)} ${v > 0 ? '+' : ''}${v}</span>`)
      .join('');
    const posMult = parts.QUALITIES[showQ]?.posMult ?? 1;
    const mech = def.mech ? mods.physics.formatMechTokens(def.mech, posMult, 10) : [];
    const mechChips = mech.map((t) => `<span class="chip">${esc(t)}</span>`).join('');
    const feats = (def.featureLabels || []).map((t) => `<span class="chip">${esc(t)}</span>`).join('');
    const weight = parts.getPartWeight(def, showQ);
    const cost = Math.round(def.baseCost * (parts.QUALITIES[showQ]?.costMult ?? 1));
    const intrinsic = def.intrinsic
      ? `<div class="tt-note">${def.intrinsic === true ? 'Drawbacks are intrinsic: quality does not soften any of them.' : `Physical, the same at every quality: ${esc(def.intrinsic.join(', '))}.`}</div>`
      : '';
    const { plan, deltas } = state.previewClick(def.id);
    let action;
    if (!plan.ok) {
      action = `<div class="tt-action no">Can't install: ${esc(plan.message)}</div>`;
    } else {
      const rows = deltas.slice(0, 12).map((d) => {
        const cls = d.good == null ? 'trade' : d.good ? 'good' : 'bad';
        return `<tr><td>${esc(d.label)}</td><td>${esc(d.from)}</td><td>→</td><td class="${cls}">${esc(d.to)}</td></tr>`;
      }).join('');
      action = `<div class="tt-action ok">Click: ${esc(plan.message)}</div>${rows ? `<table>${rows}</table>` : '<div class="tt-note">No change to the rig parameters.</div>'}`;
      if (installed) action += '<div class="tt-note">Right-click: remove with no replacement.</div>';
    }
    if (state.isPrevious(def.id)) {
      action += '<div class="tt-prev">Previous part: the second simulation runs with this back in place.</div>';
    }
    tooltip.innerHTML = `
      <div class="tt-name">${esc(def.name)}</div>
      <div class="tt-sub">${esc(def.slot)} · ${installed ? `installed (${esc(installed.quality)})` : `as ${esc(qd?.label || q)}`} · ${weight} lb · $${cost}</div>
      ${chips ? `<div class="chips">${chips}</div>` : ''}
      ${mechChips ? `<div class="chips">${mechChips}</div>` : ''}
      ${feats ? `<div class="chips">${feats}</div>` : ''}
      ${intrinsic}
      ${action}`;
    tooltip.classList.remove('hidden');
    if (card) {
      const r = card.getBoundingClientRect();
      if (!lastMouse.x) lastMouse = { x: r.right, y: r.top };
    }
    placeTooltip(lastMouse.x, lastMouse.y);
  }

  function refresh() {
    const build = state.build;
    const previous = state.previousParts();
    const prevIds = new Set(previous.map((p) => p.partId));
    for (const { card, def, badge, prevBadge } of cardsById.values()) {
      const inst = state.installedIn(def.slot).find((p) => p.partId === def.id);
      card.classList.toggle('installed', Boolean(inst));
      const isPrev = !inst && prevIds.has(def.id);
      card.classList.toggle('previous', isPrev);
      prevBadge.classList.toggle('hidden', !isPrev);
      if (inst) {
        const qd = parts.QUALITIES[inst.quality];
        badge.textContent = qd?.label || inst.quality;
        badge.style.background = qd?.color || '#ccc';
        badge.classList.remove('hidden');
        card.classList.remove('blocked');
      } else {
        badge.classList.add('hidden');
        const caps = def.capabilities || {};
        card.classList.toggle('blocked', Boolean(caps.crate));
      }
    }
    for (const { el, slot } of slotEls.values()) {
      const prevNames = previous.filter((p) => p.slot === slot.key).map((p) => parts.PARTS_CATALOG[p.partId]?.name || p.partId);
      el.querySelector('.slot-prev').textContent = prevNames.length ? `prev: ${prevNames.join(', ')} ·` : '';
      const label = el.querySelector('.slot-installed');
      const installed = state.installedIn(slot.key);
      if (slot.multi) {
        const n = parts.buildOptionSlotCount(build);
        label.textContent = `${installed.length} / ${n} used`;
        label.className = `slot-installed ${installed.length > n ? 'empty' : 'optional'}`;
      } else if (installed.length) {
        label.textContent = parts.PARTS_CATALOG[installed[0].partId]?.name || installed[0].partId;
        label.className = 'slot-installed';
      } else {
        label.textContent = 'EMPTY';
        label.className = 'slot-installed empty';
      }
    }
  }

  function highlightSlot(slotKey) {
    for (const [key, { el }] of slotEls) el.classList.toggle('hl', key === slotKey);
  }

  state.onChange(refresh);
  refresh();
  return { refresh, highlightSlot };
}
