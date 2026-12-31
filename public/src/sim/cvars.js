// Live physics tuning values (isomorphic rule module).
//
// Shipped defaults live in CVAR_DEFAULTS and are hashed with the other rules.
// `cvars` is the mutable session copy the teacher console edits; races, AI and
// tools read these values on every tick. Reload the page to restore defaults.
// Online rooms never apply a client's cvars.

function cloneDefaults() {
  return {
    abrasion: {
      smoothDirt: 0.4,
      roughDirt: 0.6,
      dirtTrack: 0.02,
      grass: 0.08,
      mud: 0.05,
      rocks: 1.4,
      offroad: 1.0,
    },
    dirt: { smoothSpeed: 0.90 },
    lateralSlopeForceCap: 0.75,
    climb: {
      gripStart: 0.20,
      gripFull: 0.45,
      tractionMin: 0.20,
      dirt: 0.65,
      rocks: 0.60,
      offroad: 0.60,
      mud: 0.45,
    },
    groove: {
      camberSmooth: 0.15,
      camberRough: 0.45,
      residualSmooth: 0.05,
      residualRough: 0.35,
    },
    terrain: {
      roughnessDeadband: 0.18,
      kinkDeadband: 0.12,
      compressionDeadband: 0.35,
      supportTolerance: 2.0,
      contactFollow: 0.50,
      contactSmooth: 3.5,
    },
  };
}

/** Frozen shipped values. The compat hash reads this, not the live session copy. */
export const CVAR_DEFAULTS = Object.freeze(cloneDefaults());

/** Session copy. Teacher `cvar` mutates this; it is not part of the compat hash. */
export const cvars = cloneDefaults();

const LIMITS = {
  'abrasion.smoothDirt': [0, 4],
  'abrasion.roughDirt': [0, 4],
  'abrasion.dirtTrack': [0, 4],
  'abrasion.grass': [0, 4],
  'abrasion.mud': [0, 4],
  'abrasion.rocks': [0, 4],
  'abrasion.offroad': [0, 4],
  'dirt.smoothSpeed': [0.2, 1.2],
  lateralSlopeForceCap: [0.05, 1.5],
  'climb.gripStart': [0, 1],
  'climb.gripFull': [0.01, 2],
  'climb.tractionMin': [0, 1],
  'climb.dirt': [0, 1],
  'climb.rocks': [0, 1],
  'climb.offroad': [0, 1],
  'climb.mud': [0, 1],
  'groove.camberSmooth': [0, 1],
  'groove.camberRough': [0.01, 2],
  'groove.residualSmooth': [0, 2],
  'groove.residualRough': [0.01, 4],
  'terrain.roughnessDeadband': [0, 2],
  'terrain.kinkDeadband': [0, 2],
  'terrain.compressionDeadband': [0, 4],
  'terrain.supportTolerance': [0, 8],
  'terrain.contactFollow': [0, 2],
  'terrain.contactSmooth': [0, 12],
};

function canonKey(obj, key) {
  if (!obj || typeof obj !== 'object') return null;
  if (key in obj) return key;
  const want = String(key).toLowerCase();
  for (const name of Object.keys(obj)) {
    if (name.toLowerCase() === want) return name;
  }
  return null;
}

function walk(root, path) {
  const parts = path.split('.');
  let cur = root;
  for (let i = 0; i < parts.length - 1; i++) {
    const key = canonKey(cur, parts[i]);
    if (!key || typeof cur[key] !== 'object') return null;
    cur = cur[key];
  }
  const key = canonKey(cur, parts[parts.length - 1]);
  if (!key || typeof cur[key] !== 'number') return null;
  return { obj: cur, key };
}

export function listCvars() {
  const rows = [];
  const visit = (live, defs, prefix) => {
    for (const key of Object.keys(defs)) {
      const path = prefix ? `${prefix}.${key}` : key;
      if (defs[key] && typeof defs[key] === 'object') visit(live[key], defs[key], path);
      else rows.push({ name: path, value: live[key], fallback: defs[key] });
    }
  };
  visit(cvars, CVAR_DEFAULTS, '');
  return rows;
}

export function getCvar(name) {
  const hit = walk(cvars, name);
  return hit ? hit.obj[hit.key] : undefined;
}

export function setCvar(name, value) {
  const hit = walk(cvars, name);
  if (!hit) return { ok: false, error: `Unknown cvar '${name}'. Type cvar help.` };
  const n = Number(value);
  if (!Number.isFinite(n)) return { ok: false, error: `cvar ${name} needs a number.` };
  const limitKey = Object.keys(LIMITS).find((k) => k.toLowerCase() === String(name).toLowerCase());
  const range = limitKey ? LIMITS[limitKey] : null;
  if (range && (n < range[0] || n > range[1])) {
    return { ok: false, error: `cvar ${name} must be between ${range[0]} and ${range[1]}.` };
  }
  hit.obj[hit.key] = n;
  return { ok: true, name, value: n };
}

export function resetCvars() {
  const fresh = cloneDefaults();
  const copy = (dst, src) => {
    for (const key of Object.keys(src)) {
      if (src[key] && typeof src[key] === 'object') copy(dst[key], src[key]);
      else dst[key] = src[key];
    }
  };
  copy(cvars, fresh);
}

/** Resolve `cvar abrasion smoothDirt` or `cvar abrasion.smoothDirt` to a dotted name. */
export function cvarNameFromArgs(args) {
  if (!args.length) return '';
  if (args.length === 1) return args[0];
  if (args[0].includes('.')) return args[0];
  return `${args[0]}.${args[1]}`;
}

export function runCvarCommand(args) {
  const head = String(args[0] || '').toLowerCase();
  if (!args.length || head === 'help' || head === '?') {
    const lines = ['CVAR HELP  name [value]   session-only teacher tuning'];
    for (const row of listCvars()) {
      const mark = row.value === row.fallback ? '' : `  (default ${row.fallback})`;
      lines.push(`${row.name.padEnd(28)} ${row.value}${mark}`);
    }
    lines.push('cvar reset                 restore shipped defaults');
    return lines.join('\n');
  }
  if (head === 'reset') {
    resetCvars();
    return 'Cvars restored to shipped defaults.';
  }
  const grouped = args.length >= 2 && !args[0].includes('.') && Number.isNaN(Number(args[1]));
  const name = grouped ? `${args[0]}.${args[1]}` : args[0];
  const valueTok = grouped ? args[2] : args[1];
  if (valueTok === undefined) {
    const v = getCvar(name);
    if (v === undefined) return `Unknown cvar '${name}'. Type cvar help.`;
    return `${name} = ${v}`;
  }
  const res = setCvar(name, valueTok);
  return res.ok ? `${res.name} = ${res.value}` : res.error;
}
