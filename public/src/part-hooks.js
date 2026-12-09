// Deterministic Plugin Hook System for Full Send Vehicle Parts.
// Isomorphic (Browser + Node.js). Separates authoritative simulation hooks (`sim`)
// from client-only visual/audio hooks (`cosmetic`).

export const SIM_HOOK_NAMES = Object.freeze([
  'onComputeBuildStats',
  'onBuildSpec',
  'onRaceInit',
  'onPhysicsStep',
  'onPowerAndTorque',
  'onAccelAndTopSpeed',
  'onTractionAndHandling',
  'onSuspensionAndTerrain',
  'onFuelConsumption',
  'onDamageAndDurability',
  'onRaceComplete',
]);

export const COSMETIC_HOOK_NAMES = Object.freeze([
  'onVisualEffect',
  'onAudioEffect',
]);

export const SIM_HOOK_SET = new Set(SIM_HOOK_NAMES);
export const COSMETIC_HOOK_SET = new Set(COSMETIC_HOOK_NAMES);

export const STACKING_MODES = Object.freeze(['add', 'multiply', 'modify', 'override']);
export const STACKING_MODE_SET = new Set(STACKING_MODES);

// Deterministic slot tie-break order (matches REQUIRED_SLOTS then OPTIONAL_SLOTS)
export const SLOT_PRIORITY_ORDER = Object.freeze({
  frontSuspension: 0,
  rearSuspension: 1,
  frontAxle: 2,
  rearAxle: 3,
  frontBrakes: 4,
  rearBrakes: 5,
  steering: 6,
  engine: 7,
  tires: 8,
  transmission: 9,
  drivetrain: 10,
  options: 11,
});

function asciiCompare(a, b) {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function clampPriority(p) {
  const n = Number(p);
  if (!Number.isFinite(n)) return 0;
  return Math.max(-100, Math.min(100, n));
}

/**
 * Normalize a raw hook declaration (function or { priority, mode, handler })
 * into a canonical descriptor.
 */
export function normalizeHookDescriptor(raw, hookName, partId = 'unknown') {
  if (typeof raw === 'function') {
    return {
      priority: 0,
      mode: 'modify',
      handler: raw,
    };
  }
  if (!raw || typeof raw !== 'object' || typeof raw.handler !== 'function') {
    throw new Error(`Invalid hook "${hookName}" on part "${partId}": expected function or { handler }`);
  }
  const mode = raw.mode || 'modify';
  if (!STACKING_MODE_SET.has(mode)) {
    throw new Error(
      `Invalid stacking mode "${mode}" for hook "${hookName}" on part "${partId}". Allowed: ${STACKING_MODES.join(', ')}`
    );
  }
  return {
    priority: clampPriority(raw.priority ?? 0),
    mode,
    handler: raw.handler,
  };
}

/**
 * Compile all active (non-broken) equipped parts in a build into a pre-sorted,
 * fast-dispatch hook table and merged capabilities map.
 *
 * Called on build stat computation, race init, and whenever a part breaks mid-race.
 */
export function compilePartHooksFromBuild(build, catalog, { includeCosmetic = true } = {}) {
  const sim = {};
  const cosmetic = {};
  const capabilities = {};
  const activePartIds = [];
  let hasAnySimHooks = false;
  let hasAnyCosmeticHooks = false;

  if (build && build.parts && catalog) {
    const slotKeys = Object.keys(build.parts).sort((a, b) => {
      const oa = SLOT_PRIORITY_ORDER[a] ?? 99;
      const ob = SLOT_PRIORITY_ORDER[b] ?? 99;
      if (oa !== ob) return oa - ob;
      return asciiCompare(a, b);
    });

    for (const slotKey of slotKeys) {
      const raw = build.parts[slotKey];
      if (!raw) continue;
      const list = Array.isArray(raw) ? raw : [raw];
      const slotOrder = SLOT_PRIORITY_ORDER[slotKey] ?? 99;

      for (const inst of list) {
        if (!inst || inst.broken) continue;
        const partDef = catalog[inst.partId];
        if (!partDef) continue;

        activePartIds.push(partDef.id);

        if (partDef.capabilities && typeof partDef.capabilities === 'object') {
          for (const [capKey, capVal] of Object.entries(partDef.capabilities)) {
            if (capVal !== undefined && capVal !== false && capVal !== null) {
              capabilities[capKey] = capVal;
            }
          }
        }

        const hooks = partDef.hooks;
        if (!hooks || typeof hooks !== 'object') continue;

        if (hooks.sim && typeof hooks.sim === 'object') {
          for (const [hookName, rawDesc] of Object.entries(hooks.sim)) {
            if (!SIM_HOOK_SET.has(hookName)) continue;
            const desc = normalizeHookDescriptor(rawDesc, hookName, partDef.id);
            if (!sim[hookName]) sim[hookName] = [];
            sim[hookName].push({
              partId: partDef.id,
              slot: slotKey,
              quality: inst.quality || 'STANDARD',
              priority: desc.priority,
              mode: desc.mode,
              slotOrder,
              handler: desc.handler,
              partDef,
            });
            hasAnySimHooks = true;
          }
        }

        if (includeCosmetic && hooks.cosmetic && typeof hooks.cosmetic === 'object') {
          for (const [hookName, rawDesc] of Object.entries(hooks.cosmetic)) {
            if (!COSMETIC_HOOK_SET.has(hookName)) continue;
            const desc = normalizeHookDescriptor(rawDesc, hookName, partDef.id);
            if (!cosmetic[hookName]) cosmetic[hookName] = [];
            cosmetic[hookName].push({
              partId: partDef.id,
              slot: slotKey,
              quality: inst.quality || 'STANDARD',
              priority: desc.priority,
              mode: desc.mode,
              slotOrder,
              handler: desc.handler,
              partDef,
            });
            hasAnyCosmeticHooks = true;
          }
        }
      }
    }
  }

  const entryComparator = (a, b) => {
    if (a.priority !== b.priority) return a.priority - b.priority;
    if (a.slotOrder !== b.slotOrder) return a.slotOrder - b.slotOrder;
    return asciiCompare(a.partId, b.partId);
  };

  for (const entries of Object.values(sim)) {
    entries.sort(entryComparator);
  }
  for (const entries of Object.values(cosmetic)) {
    entries.sort(entryComparator);
  }

  return {
    sim,
    cosmetic,
    capabilities,
    activePartIds,
    hasAnySimHooks,
    hasAnyCosmeticHooks,
  };
}

function applyAdd(current, delta) {
  if (typeof current === 'number' && typeof delta === 'number' && Number.isFinite(delta)) {
    return current + delta;
  }
  if (current && typeof current === 'object' && delta && typeof delta === 'object') {
    const out = { ...current };
    for (const [k, v] of Object.entries(delta)) {
      if (typeof v === 'number' && Number.isFinite(v)) {
        out[k] = (typeof out[k] === 'number' ? out[k] : 0) + v;
      }
    }
    return out;
  }
  return current;
}

function applyMultiply(current, factor) {
  if (typeof current === 'number' && typeof factor === 'number' && Number.isFinite(factor)) {
    return current * factor;
  }
  if (current && typeof current === 'object' && factor && typeof factor === 'object') {
    const out = { ...current };
    for (const [k, v] of Object.entries(factor)) {
      if (typeof v === 'number' && Number.isFinite(v) && typeof out[k] === 'number') {
        out[k] = out[k] * v;
      }
    }
    return out;
  }
  return current;
}

/**
 * Execute all registered hooks for `domain` ('sim' | 'cosmetic') and `hookName`.
 *
 * Execution & stacking semantics:
 *  1. Override pass: 'override' hooks are evaluated in descending priority order
 *     (highest priority wins, tie-broken by slotOrder then partId). The first
 *     override returning a non-undefined value replaces the result and short-circuits.
 *  2. Standard pipeline: 'add', 'multiply', and 'modify' hooks run in ascending
 *     priority order (lowest priority first, tie-broken by slotOrder then partId).
 */
export function runPartHook(compiledHooks, domain, hookName, ctx, initialValue) {
  const bucket = compiledHooks && compiledHooks[domain];
  const entries = bucket && bucket[hookName];
  if (!entries || entries.length === 0) {
    return initialValue;
  }

  // 1. Check override hooks (highest priority wins)
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i];
    if (entry.mode !== 'override') continue;
    const entryCtx = {
      ...ctx,
      partId: entry.partId,
      slot: entry.slot,
      quality: entry.quality,
      partDef: entry.partDef,
      overridden: false,
    };
    const res = entry.handler(entryCtx, initialValue, initialValue);
    if (res !== undefined) {
      return res;
    }
  }

  // 2. Run add / multiply / modify hooks in deterministic ascending priority order
  let current = initialValue;
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (entry.mode === 'override') continue;
    const entryCtx = {
      ...ctx,
      partId: entry.partId,
      slot: entry.slot,
      quality: entry.quality,
      partDef: entry.partDef,
    };
    const res = entry.handler(entryCtx, current, initialValue);
    if (res === undefined) continue;

    if (entry.mode === 'add') {
      current = applyAdd(current, res);
    } else if (entry.mode === 'multiply') {
      current = applyMultiply(current, res);
    } else {
      current = res;
    }
  }

  return current;
}

export function runSimHook(racerOrHooks, hookName, ctx, initialValue) {
  const hooks = racerOrHooks && racerOrHooks._partHooks ? racerOrHooks._partHooks : racerOrHooks;
  return runPartHook(hooks, 'sim', hookName, ctx, initialValue);
}

export function runCosmeticHook(racerOrHooks, hookName, ctx, initialValue) {
  const hooks = racerOrHooks && racerOrHooks._partHooks ? racerOrHooks._partHooks : racerOrHooks;
  return runPartHook(hooks, 'cosmetic', hookName, ctx, initialValue);
}

/**
 * Query a declarative capability flag on a racer (works on both local racers with
 * compiled hooks and remote/networked racers whose capabilities are synced via snapshots).
 */
export function hasRacerCapability(racer, capKey) {
  if (!racer || !capKey) return false;
  if (racer._partHooks && racer._partHooks.capabilities && racer._partHooks.capabilities[capKey]) {
    return true;
  }
  if (racer.capabilities && racer.capabilities[capKey]) {
    return true;
  }
  if (racer.spec && racer.spec.capabilities && racer.spec.capabilities[capKey]) {
    return true;
  }
  return false;
}

export function getRacerCapability(racer, capKey, fallback = null) {
  if (!racer || !capKey) return fallback;
  if (racer._partHooks && racer._partHooks.capabilities && racer._partHooks.capabilities[capKey] !== undefined) {
    return racer._partHooks.capabilities[capKey];
  }
  if (racer.capabilities && racer.capabilities[capKey] !== undefined) {
    return racer.capabilities[capKey];
  }
  if (racer.spec && racer.spec.capabilities && racer.spec.capabilities[capKey] !== undefined) {
    return racer.spec.capabilities[capKey];
  }
  return fallback;
}
