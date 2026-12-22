// Rig Lab build state: the build on the lift, a per-slot install history (so a second click on a
// part puts back what it replaced), the rig overrides, and everything derived from them.

import { deriveSpec, derivedRows, RIG_PARAMS } from './rig-params.mjs';

const clone = (v) => (v == null ? v : JSON.parse(JSON.stringify(v)));
/** true = better, false = worse, null = a tradeoff. */
const judge = (better, up) => (better == null ? null : better === 'higher' ? up : !up);

/** The car every new player starts with: cheapest LOW part in each required slot. */
export function starterBuild(parts) {
  const installed = {};
  for (const slot of parts.REQUIRED_SLOTS) {
    const cheapest = parts.getPartsForSlot(slot.key).reduce((a, b) => (b.baseCost < a.baseCost ? b : a));
    installed[slot.key] = { partId: cheapest.id, quality: 'LOW', broken: false };
  }
  installed.options = [];
  return { id: 'starter', name: 'STARTER', chassisId: 'suv_4dr', chassisQuality: 'LOW', parts: installed };
}

export class BuildState {
  constructor(mods) {
    this.mods = mods;
    this.listeners = new Set();
    this.installQuality = 'STANDARD';
    this.overrides = {};
    this.baseId = 'starter';
    this.loadBase('starter');
  }

  onChange(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  emit(reason) {
    this.derived = this.derive(this.build, this.overrides);
    for (const fn of this.listeners) fn(reason);
  }

  /** Base builds offered in the top bar: the starter plus every shared template. */
  baseOptions() {
    const out = [{ id: 'starter', label: 'Starter (cheapest LOW parts)', group: 'Starter' }];
    for (const tpl of this.mods.templates.getAllTemplates()) {
      out.push({ id: tpl.id, label: `${tpl.name || tpl.id} (${tpl.quality || 'STANDARD'})`, group: tpl.group || 'custom' });
    }
    return out;
  }

  /** A fresh build for a base id ('starter' or a template id); unknown ids give the starter. */
  buildFor(id) {
    const { parts, templates } = this.mods;
    const tpl = id === 'starter' ? null : templates.getTemplateById(id);
    const build = tpl ? templates.instantiateTemplateBuild(tpl) : starterBuild(parts);
    if (!Array.isArray(build.parts.options)) build.parts.options = [];
    return build;
  }

  loadBase(id) {
    const build = this.buildFor(id);
    this.baseId = id;
    this.build = build;
    this.history = {};
    this.optAdded = new Set();
    this.optRemoved = new Map();
    this.emit('build');
  }

  /**
   * Parts a click replaced or took off and that a second click would put back: the top of each
   * slot's history, plus options removed by click. Right-click forgets them.
   */
  previousParts() {
    const out = [];
    for (const [slot, hist] of Object.entries(this.history)) {
      const top = hist[hist.length - 1];
      if (top) out.push({ slot, ...top });
    }
    for (const entry of this.optRemoved.values()) out.push({ slot: 'options', ...entry });
    return out;
  }

  hasPrevious() {
    return this.previousParts().length > 0 || this.optAdded.size > 0;
  }

  isPrevious(partId) {
    return this.previousParts().some((p) => p.partId === partId);
  }

  /** The same rig with every previous part back in place (and newly added options off). */
  previousBuild() {
    const build = clone(this.build);
    for (const p of this.previousParts()) {
      if (p.slot === 'options') continue;
      build.parts[p.slot] = { partId: p.partId, quality: p.quality, broken: Boolean(p.broken) };
    }
    build.parts.options = (build.parts.options || []).filter((o) => !this.optAdded.has(o.partId));
    for (const entry of this.optRemoved.values()) build.parts.options.push(clone(entry));
    return build;
  }

  setChassis(chassisId) {
    this.build.chassisId = chassisId;
    this.emit('build');
  }

  setChassisQuality(q) {
    this.build.chassisQuality = q;
    this.emit('build');
  }

  setInstallQuality(q) {
    this.installQuality = q;
    this.emit('quality');
  }

  isInstalled(partId) {
    return this.mods.parts.getAllInstalledParts(this.build).some((p) => p.partId === partId);
  }

  installedIn(slotKey) {
    return this.mods.parts.getInstalledPartsForSlot(this.build, slotKey);
  }

  /** What a left click on `partId` would do: { action, build, message, ok }. Pure. */
  planClick(partId) {
    const { parts } = this.mods;
    const def = parts.PARTS_CATALOG[partId];
    if (!def) return { ok: false, message: 'Unknown part.' };
    const build = clone(this.build);
    const multi = parts.isMultiSlot(def.slot);
    if (multi) {
      const list = build.parts.options || (build.parts.options = []);
      const idx = list.findIndex((p) => p.partId === partId);
      if (idx >= 0) {
        list.splice(idx, 1);
        return { ok: true, action: 'remove', build, message: `Remove ${def.name}.` };
      }
      const check = parts.checkPartInstall(def, build, this.installQuality);
      if (!check.ok) return { ok: false, message: check.reason };
      list.push({ partId, quality: this.installQuality, broken: false });
      return { ok: true, action: 'install', build, message: `Add ${def.name} (${this.installQuality}).` };
    }
    const current = build.parts[def.slot] || null;
    if (current && current.partId === partId) {
      const hist = this.history[def.slot] || [];
      const prev = hist.length ? hist[hist.length - 1] : null;
      if (prev) build.parts[def.slot] = clone(prev);
      else delete build.parts[def.slot];
      const prevName = prev ? parts.PARTS_CATALOG[prev.partId]?.name || prev.partId : null;
      return {
        ok: true,
        action: 'restore',
        build,
        restored: prev,
        message: prevName ? `Uninstall and put back ${prevName}.` : 'Uninstall (nothing to put back: the slot will be empty).',
      };
    }
    delete build.parts[def.slot];
    const check = parts.checkPartInstall(def, build, this.installQuality);
    if (!check.ok) return { ok: false, message: check.reason };
    build.parts[def.slot] = { partId, quality: this.installQuality, broken: false };
    const curName = current ? parts.PARTS_CATALOG[current.partId]?.name || current.partId : null;
    return {
      ok: true,
      action: 'install',
      build,
      replaced: current,
      message: curName ? `Install (${this.installQuality}), replacing ${curName}.` : `Install (${this.installQuality}).`,
    };
  }

  click(partId) {
    const plan = this.planClick(partId);
    if (!plan.ok) return plan;
    const def = this.mods.parts.PARTS_CATALOG[partId];
    if (!this.mods.parts.isMultiSlot(def.slot)) {
      const hist = this.history[def.slot] || (this.history[def.slot] = []);
      if (plan.action === 'install') hist.push(plan.replaced ? clone(plan.replaced) : null);
      else if (plan.action === 'restore') hist.pop();
      if (!hist.length) delete this.history[def.slot];
    } else if (plan.action === 'install') {
      if (this.optRemoved.has(partId)) this.optRemoved.delete(partId);
      else this.optAdded.add(partId);
    } else if (plan.action === 'remove') {
      const entry = (this.build.parts.options || []).find((o) => o.partId === partId);
      if (this.optAdded.has(partId)) this.optAdded.delete(partId);
      else if (entry) this.optRemoved.set(partId, clone(entry));
    }
    this.build = plan.build;
    this.emit('build');
    return plan;
  }

  /** Right click: take the part off with no replacement. */
  remove(partId) {
    const { parts } = this.mods;
    const def = parts.PARTS_CATALOG[partId];
    if (!def || !this.isInstalled(partId)) return { ok: false, message: 'Not installed.' };
    if (parts.isMultiSlot(def.slot)) {
      this.build.parts.options = (this.build.parts.options || []).filter((p) => p.partId !== partId);
      this.optAdded.delete(partId);
      this.optRemoved.delete(partId);
    } else {
      delete this.build.parts[def.slot];
      delete this.history[def.slot];
    }
    this.emit('build');
    return { ok: true, message: `Removed ${def.name}; slot left empty.` };
  }

  setOverride(key, value) {
    this.overrides[key] = value;
    this.emit('override');
  }

  clearOverride(key) {
    delete this.overrides[key];
    this.emit('override');
  }

  clearOverrides() {
    this.overrides = {};
    this.emit('override');
  }

  hasOverrides() {
    return Object.keys(this.overrides).length > 0;
  }

  /** stats, spec, base (parts-only) values, readout, rig params and legality for a build. */
  derive(build, overrides) {
    const m = this.mods;
    const { stats, spec, baseStats, baseSpec } = deriveSpec(m, build, overrides);
    const readout = m.readout.buildReadout(stats, spec);
    const params = RIG_PARAMS.map((p) => ({
      ...p,
      value: p.read(spec, stats),
      base: p.read(baseSpec, baseStats),
      overridden: Number.isFinite(overrides?.[p.key]),
    }));
    let problems = [];
    try {
      problems = m.readout.buildLegalityProblems(build, 'HIGH').filter((s) => !/above class/.test(s));
    } catch (err) {
      problems = [String(err.message || err)];
    }
    return { build, stats, spec, baseStats, baseSpec, readout, params, derived: derivedRows(m, spec, stats, readout), problems };
  }

  /** Before/after of the key rig figures for a left click on `partId` (tooltip preview). */
  previewClick(partId) {
    const plan = this.planClick(partId);
    if (!plan.ok) return { plan, deltas: [] };
    const after = this.derive(plan.build, this.overrides);
    const before = this.derived;
    const deltas = [];
    for (let i = 0; i < before.params.length; i++) {
      const a = before.params[i];
      const b = after.params[i];
      if (!Number.isFinite(a.value) || !Number.isFinite(b.value)) continue;
      const span = Math.abs(a.value) > 1e-6 ? Math.abs(b.value - a.value) / Math.abs(a.value) : Math.abs(b.value - a.value);
      if (span < 0.005) continue;
      const better = a.better === undefined ? 'higher' : a.better;
      deltas.push({ label: a.label, from: a.fmt(a.value), to: b.fmt(b.value), good: judge(better, b.value > a.value), key: a.key });
    }
    const extra = [
      ['Top speed', before.readout.topSpeedMph, after.readout.topSpeedMph, (v) => `${v.toFixed(1)} mph`, 'higher'],
      ['Launch', before.readout.launchAccel, after.readout.launchAccel, (v) => `${v.toFixed(0)} wu/s²`, 'higher'],
      ['Weight', before.stats.totalWeight, after.stats.totalWeight, (v) => `${Math.round(v)} lb`, 'lower'],
    ];
    for (const [label, a, b, f, better] of extra) {
      if (Number.isFinite(a) && Number.isFinite(b) && Math.abs(b - a) > Math.abs(a) * 0.003) {
        deltas.push({ label, from: f(a), to: f(b), good: judge(better, b > a), key: label });
      }
    }
    return { plan, deltas, after };
  }
}
