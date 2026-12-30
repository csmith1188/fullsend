// Auto-Discovering, Validating Vehicle Part Registry for Full Send.
// Isomorphic (Browser + Node.js):
//   - Node.js: scans public/src/parts/**/*.js directly from the trusted local filesystem.
//   - Browser: fetches /parts-manifest.json and imports each trusted part module.

import {
  SIM_HOOK_SET,
  COSMETIC_HOOK_SET,
  normalizeHookDescriptor,
} from './part-hooks.js';
import { validateMechBlock } from './sim/mech-profile.js';

export const VALID_PART_SLOTS = Object.freeze([
  'suspension',
  'axles',
  'frontBrakes',
  'rearBrakes',
  'steering',
  'engine',
  'tires',
  'transmission',
  'drivetrain',
  'options',
  'tool',
]);

export const VALID_PART_SLOT_SET = new Set(VALID_PART_SLOTS);

export const VALID_TOOL_ACTIONS = Object.freeze(['remove', 'repair', 'install']);
export const VALID_TOOL_ACTION_SET = new Set(VALID_TOOL_ACTIONS);

// In display order (part-order.js).
export const PART_CATEGORIES = Object.freeze([
  'engines',
  'transmissions',
  'drivetrains',
  'axles',
  'tires',
  'steering',
  'suspension',
  'brakes',
  'options',
  'tools',
]);

export const SLOT_TO_CATEGORY = Object.freeze({
  suspension: 'suspension',
  axles: 'axles',
  frontBrakes: 'brakes',
  rearBrakes: 'brakes',
  steering: 'steering',
  engine: 'engines',
  tires: 'tires',
  transmission: 'transmissions',
  drivetrain: 'drivetrains',
  options: 'options',
  tool: 'tools',
});

export const EFFECT_KEYS = Object.freeze([
  'handling',
  'lift',
  'power',
  'torque',
  'wearArmor',
  'impactArmor',
]);

export const EFFECT_KEY_SET = new Set(EFFECT_KEYS);

const PART_ID_RE = /^[a-z0-9_]+$/;
const SAFE_MANIFEST_PATH_RE = /^parts\/[a-z0-9_-]+\/[a-z0-9_]+\.js$/;

/**
 * Optional identity helper for part authors to declare a part module.
 */
export function definePart(def) {
  return def;
}

/**
 * Validate and normalize a loaded part definition module.
 * Throws a descriptive error if the part is malformed.
 */
export function validatePartDefinition(raw, sourceLabel = 'unknown', expectedId = null) {
  if (!raw || typeof raw !== 'object') {
    throw new Error(`[PartsRegistry] Invalid part module (${sourceLabel}): default export must be an object`);
  }

  const id = String(raw.id || '').trim();
  if (!id || !PART_ID_RE.test(id)) {
    throw new Error(`[PartsRegistry] Invalid part id "${raw.id}" in ${sourceLabel}`);
  }
  if (expectedId && id !== expectedId) {
    throw new Error(`[PartsRegistry] Part id "${id}" does not match filename "${expectedId}.js" in ${sourceLabel}`);
  }

  const slot = String(raw.slot || '').trim();
  if (!VALID_PART_SLOT_SET.has(slot)) {
    throw new Error(`[PartsRegistry] Invalid slot "${slot}" on part "${id}" (${sourceLabel})`);
  }

  const category = String(raw.category || SLOT_TO_CATEGORY[slot] || '').trim();
  if (!category) {
    throw new Error(`[PartsRegistry] Missing category on part "${id}" (${sourceLabel})`);
  }

  const isToolSlot = slot === 'tool';
  const required = typeof raw.required === 'boolean'
    ? raw.required
    : (slot !== 'options' && !isToolSlot);
  if (isToolSlot && required) {
    throw new Error(`[PartsRegistry] Tool part "${id}" cannot be required (${sourceLabel})`);
  }
  const name = String(raw.name || '').trim();
  if (!name) {
    throw new Error(`[PartsRegistry] Missing name on part "${id}" (${sourceLabel})`);
  }

  const baseCost = Number(raw.baseCost);
  if (!Number.isFinite(baseCost) || baseCost < 0) {
    throw new Error(`[PartsRegistry] Invalid baseCost "${raw.baseCost}" on part "${id}" (${sourceLabel})`);
  }

  const weight = Number(raw.weight);
  if (!Number.isFinite(weight) || weight < 0) {
    throw new Error(`[PartsRegistry] Invalid weight "${raw.weight}" on part "${id}" (${sourceLabel})`);
  }

  const complexity = Number(raw.complexity ?? 1);
  if (!Number.isInteger(complexity) || complexity < 0 || complexity > 3) {
    throw new Error(`[PartsRegistry] Invalid complexity "${raw.complexity}" on part "${id}" (expected integer 0..3)`);
  }

  // Validate effects
  const effects = {};
  if (raw.effects !== undefined) {
    if (!raw.effects || typeof raw.effects !== 'object' || Array.isArray(raw.effects)) {
      throw new Error(`[PartsRegistry] effects must be a plain object on part "${id}"`);
    }
    for (const [k, v] of Object.entries(raw.effects)) {
      if (!EFFECT_KEY_SET.has(k)) {
        throw new Error(`[PartsRegistry] Unknown effect stat "${k}" on part "${id}"`);
      }
      const num = Number(v);
      if (!Number.isFinite(num)) {
        throw new Error(`[PartsRegistry] Non-finite effect "${k}" on part "${id}"`);
      }
      if (num !== 0) {
        effects[k] = num;
      }
    }
  }

  // Validate optional intrinsic effects: true (every negative effect) or a list of stats whose
  // effect is physical and does not change with quality. A listed positive effect (tire size) is
  // physical too: it neither scales with quality nor goes away when the part breaks.
  let intrinsic = null;
  if (raw.intrinsic !== undefined && raw.intrinsic !== null && raw.intrinsic !== false) {
    if (raw.intrinsic === true) {
      intrinsic = true;
    } else if (Array.isArray(raw.intrinsic)) {
      intrinsic = [];
      for (const k of raw.intrinsic) {
        const key = String(k);
        if (!EFFECT_KEY_SET.has(key)) {
          throw new Error(`[PartsRegistry] Unknown intrinsic stat "${key}" on part "${id}"`);
        }
        if (!effects[key]) {
          throw new Error(`[PartsRegistry] intrinsic stat "${key}" on part "${id}" has no effect to fix`);
        }
        if (!intrinsic.includes(key)) intrinsic.push(key);
      }
      intrinsic.sort();
      if (intrinsic.length === 0) intrinsic = null;
    } else {
      throw new Error(`[PartsRegistry] intrinsic must be true or an array of stats on part "${id}"`);
    }
  }

  // Validate the optional mechanical profile (sim/mech-profile.js): known fields, finite, in range.
  const mechCheck = validateMechBlock(raw.mech, id);
  if (!mechCheck.ok) {
    throw new Error(`[PartsRegistry] ${mechCheck.errors.join('; ')}`);
  }
  const mech = mechCheck.value;

  // Validate optional meta (transmissionMode, maxGears, drivetrainMode, etc.)
  const meta = raw.meta && typeof raw.meta === 'object' ? { ...raw.meta } : {};
  const transmissionMode = String(meta.transmissionMode ?? raw.transmissionMode ?? '').trim();
  const maxGearsRaw = meta.maxGears ?? raw.maxGears;
  const drivetrainMode = String(meta.drivetrainMode ?? raw.drivetrainMode ?? '').trim();

  if (transmissionMode) meta.transmissionMode = transmissionMode;
  if (maxGearsRaw !== undefined && maxGearsRaw !== null && maxGearsRaw !== '') {
    const mg = Number(maxGearsRaw);
    if (!Number.isInteger(mg) || mg < 1 || mg > 8) {
      throw new Error(`[PartsRegistry] Invalid maxGears "${maxGearsRaw}" on part "${id}"`);
    }
    meta.maxGears = mg;
  }
  if (drivetrainMode) meta.drivetrainMode = drivetrainMode;

  // Tires carry their real diameter (inches) and tread; nothing reads them out of the part id.
  if (slot === 'tires') {
    const diameter = Number(meta.tireDiameter);
    if (!Number.isFinite(diameter) || diameter < 20 || diameter > 60) {
      throw new Error(`[PartsRegistry] Tire "${id}" requires meta.tireDiameter in inches (20..60)`);
    }
    if (!PART_ID_RE.test(String(meta.tireTread || ''))) {
      throw new Error(`[PartsRegistry] Tire "${id}" requires meta.tireTread`);
    }
    meta.tireDiameter = diameter;
  }

  const toolActionRaw = meta.toolAction ?? raw.toolAction;
  if (isToolSlot) {
    const toolAction = String(toolActionRaw || '').trim();
    if (!VALID_TOOL_ACTION_SET.has(toolAction)) {
      throw new Error(
        `[PartsRegistry] Tool part "${id}" requires meta.toolAction in ${VALID_TOOL_ACTIONS.join('|')} (${sourceLabel})`
      );
    }
    meta.toolAction = toolAction;
    if (Object.keys(effects).length > 0) {
      throw new Error(`[PartsRegistry] Tool part "${id}" cannot have vehicle effects (${sourceLabel})`);
    }
  } else if (toolActionRaw !== undefined && toolActionRaw !== null && String(toolActionRaw).trim()) {
    throw new Error(`[PartsRegistry] meta.toolAction is only valid on slot "tool" (part "${id}", ${sourceLabel})`);
  }

  // Validate optional featureLabels
  const featureLabels = Array.isArray(raw.featureLabels)
    ? raw.featureLabels.map((s) => String(s).trim()).filter(Boolean)
    : [];

  // Validate optional capabilities
  const capabilities = raw.capabilities && typeof raw.capabilities === 'object' && !Array.isArray(raw.capabilities)
    ? { ...raw.capabilities }
    : {};

  // Validate optional requirements
  const requirements = raw.requirements && typeof raw.requirements === 'object' && !Array.isArray(raw.requirements)
    ? { ...raw.requirements }
    : null;

  // Validate optional hooks (strictly separated into sim vs cosmetic)
  let hooks = null;
  if (raw.hooks !== undefined && raw.hooks !== null) {
    if (isToolSlot) {
      throw new Error(`[PartsRegistry] Tool part "${id}" cannot declare hooks (${sourceLabel})`);
    }
    if (typeof raw.hooks !== 'object' || Array.isArray(raw.hooks)) {
      throw new Error(`[PartsRegistry] hooks must be an object on part "${id}"`);
    }
    for (const domain of Object.keys(raw.hooks)) {
      if (domain !== 'sim' && domain !== 'cosmetic') {
        throw new Error(`[PartsRegistry] Invalid hook domain "${domain}" on part "${id}" (use "sim" or "cosmetic")`);
      }
    }
    const simHooks = {};
    const cosmeticHooks = {};
    if (raw.hooks.sim) {
      for (const [hookName, desc] of Object.entries(raw.hooks.sim)) {
        if (!SIM_HOOK_SET.has(hookName)) {
          throw new Error(`[PartsRegistry] Unknown sim hook "${hookName}" on part "${id}"`);
        }
        simHooks[hookName] = normalizeHookDescriptor(desc, hookName, id);
      }
    }
    if (raw.hooks.cosmetic) {
      for (const [hookName, desc] of Object.entries(raw.hooks.cosmetic)) {
        if (!COSMETIC_HOOK_SET.has(hookName)) {
          throw new Error(`[PartsRegistry] Unknown cosmetic hook "${hookName}" on part "${id}"`);
        }
        cosmeticHooks[hookName] = normalizeHookDescriptor(desc, hookName, id);
      }
    }
    hooks = {
      sim: simHooks,
      cosmetic: cosmeticHooks,
    };
  }

  const normalized = {
    id,
    slot,
    category,
    required,
    name,
    baseCost,
    weight,
    complexity,
    effects,
    intrinsic,
    mech,
    icon: raw.icon ? String(raw.icon) : `assets/parts/${id}.png`,
    featureLabels,
    capabilities,
    requirements,
    meta,
    hooks,
  };

  // Preserve top-level convenience fields for backward compatibility
  if (meta.transmissionMode) normalized.transmissionMode = meta.transmissionMode;
  if (meta.maxGears !== undefined) normalized.maxGears = meta.maxGears;
  if (meta.drivetrainMode) normalized.drivetrainMode = meta.drivetrainMode;
  if (meta.tireDiameter) normalized.tireDiameter = meta.tireDiameter;
  if (meta.tireTread) normalized.tireTread = meta.tireTread;

  return normalized;
}

async function discoverNodePartFiles() {
  const { readdir, realpath } = await import('node:fs/promises');
  const path = await import('node:path');
  const { fileURLToPath } = await import('node:url');

  const srcDir = path.dirname(fileURLToPath(import.meta.url));
  const partsRoot = path.join(srcDir, 'parts');
  const realPartsRoot = await realpath(partsRoot);
  const relFiles = [];

  async function walk(dir) {
    const entries = await readdir(dir, { withFileTypes: true });
    for (const ent of entries) {
      if (ent.name.startsWith('.') || ent.name.startsWith('_')) continue;
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        await walk(full);
      } else if (ent.isFile() && ent.name.endsWith('.js')) {
        const realFile = await realpath(full);
        if (!realFile.startsWith(realPartsRoot + path.sep)) {
          throw new Error(`[PartsRegistry] Refusing to load untrusted symlink outside parts/: ${full}`);
        }
        const rel = path.relative(srcDir, full).split(path.sep).join('/');
        if (!SAFE_MANIFEST_PATH_RE.test(rel)) {
          throw new Error(`[PartsRegistry] Invalid part module path "${rel}"`);
        }
        relFiles.push(rel);
      }
    }
  }

  await walk(partsRoot);
  relFiles.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return relFiles;
}

async function discoverBrowserPartFiles(cacheBust = '') {
  const manifestUrl = new URL('/parts-manifest.json', import.meta.url);
  if (cacheBust) {
    manifestUrl.searchParams.set('v', cacheBust);
  }
  const resp = await fetch(manifestUrl, { cache: 'no-cache' });
  if (!resp.ok) {
    throw new Error(`[PartsRegistry] Failed to load parts manifest (${manifestUrl}): HTTP ${resp.status}`);
  }
  const payload = await resp.json();
  const files = Array.isArray(payload && payload.files) ? payload.files : [];
  const validated = [];
  for (const rel of files) {
    const clean = String(rel || '').replace(/^\/+/, '');
    if (/\/_[^/]+\.js$/.test(clean)) continue; // shared data, not a part (the Node walk skips these too)
    if (!SAFE_MANIFEST_PATH_RE.test(clean)) {
      throw new Error(`[PartsRegistry] Rejected untrusted part path in manifest: "${rel}"`);
    }
    validated.push(clean);
  }
  validated.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return validated;
}

/**
 * Discover, validate, and register all part modules under public/src/parts/.
 */
export async function loadPartsRegistry({ cacheBust = '' } = {}) {
  const isNode = import.meta.url.startsWith('file:');
  const relFiles = isNode
    ? await discoverNodePartFiles()
    : await discoverBrowserPartFiles(cacheBust);

  const catalog = {};
  const byCategory = {};
  const list = [];

  const modules = await Promise.all(
    relFiles.map(async (relPath) => {
      const modUrl = new URL(`./${relPath}`, import.meta.url);
      if (cacheBust) {
        modUrl.searchParams.set('v', cacheBust);
      }
      const mod = await import(modUrl.href);
      return { relPath, def: mod.default ?? mod.part ?? null };
    })
  );

  for (const { relPath, def } of modules) {
    const fileStem = relPath.split('/').pop().replace(/\.js$/, '');
    const part = validatePartDefinition(def, relPath, fileStem);
    if (catalog[part.id]) {
      throw new Error(`[PartsRegistry] Duplicate part id "${part.id}" in ${relPath}`);
    }
    part._modulePath = relPath;
    catalog[part.id] = part;
    list.push(part);
    if (!byCategory[part.category]) byCategory[part.category] = [];
    byCategory[part.category].push(part);
  }

  return {
    catalog,
    list,
    byCategory,
    files: relFiles,
  };
}
