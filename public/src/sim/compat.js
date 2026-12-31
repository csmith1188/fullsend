// Simulation compatibility hash.
//
// SIM_COMPAT_HASH names everything that decides a race outcome: the protocol version,
// a hand-bumped physics revision, the source of every exported function and class in
// the simulation modules, their constant tables, the parts catalog (stats, mech blocks
// and hook sources), chassis and quality tables, and the AI vehicle templates.
// The per-race track digest (heights, surfaces, mud, scenery, water, structures) is
// checked separately by computeTrackBufferDigest, because it depends on the map.
//
// Browser and Node compute it from the same module files, so they agree unless the
// code really differs (a stale cached page, or a server restarted on new code while a
// race was in flight). A mismatch is refused with VERSION_MISMATCH: never re-scored.
// Isomorphic: no window, document or Node APIs.

import * as Constants from './constants.js';
import * as Materials from './materials.js';
import * as Cvars from './cvars.js';
import * as MechProfile from './mech-profile.js';
import * as Driveline from './driveline.js';
import * as TerrainContact from './terrain-contact.js';
import * as DamageModel from './damage-model.js';
import * as JumpPredictor from './jump-predictor.js';
import * as TireModel from './tire-model.js';
import * as WorldStep from './world-step.js';
import * as StateFields from './state-fields.js';
import * as RouteModel from './route-model.js';
import * as Physics from '../physics.js';
import * as Config from '../config.js';
import * as PartsData from '../parts-data.js';
import * as PartHooks from '../part-hooks.js';
import * as Ai from '../ai.js';
import * as TrackModule from '../track.js';
import * as Structures from '../structures.js';
import * as DummyCars from '../dummy-cars.js';
import * as FlagPoles from '../flag-poles.js';
import * as LightPosts from '../light-posts.js';
import * as FloodWater from '../flood-water.js';
import * as HeightCodec from '../height-codec.js';
import * as RaceExtras from '../race-extras.js';
import * as RaceExtrapolator from '../race-extrapolator.js';
import * as RouteBake from '../route-bake.js';
import * as AiCorridor from '../ai/corridor.js';
import * as AiLinePlanner from '../ai/line-planner.js';
import * as AiBoostPolicy from '../ai/boost-policy.js';
import * as AiDriverProfile from '../ai/driver-profile.js';
import * as AiBehaviorContext from '../ai/behavior-context.js';
import * as AiSkill from '../ai/skill.js';
import * as AiManeuver from '../ai/maneuver.js';
import * as TransientModel from './transient-model.js';
import * as AiRacePressure from '../ai/race-pressure.js';
import { getAllTemplates } from '../vehicle-templates.js';
import { PHYSICS_REVISION } from './constants.js';

export { PHYSICS_REVISION };

// Exports that are runtime counters or caches, not rules.
const MUTABLE_EXPORTS = new Set(['physicsGuard', 'hookGuard', 'cvars']);
// Reloadable data (reloadPartsCatalog, reloadVehicleTemplates): hashed fresh on every call.
const LIVE_DATA_EXPORTS = new Set(['PARTS_CATALOG', 'PARTS_LIST', 'PARTS_BY_CATEGORY']);

// Modules whose every export (functions as source, data as values) is part of the rules.
const RULE_MODULES = [
  ['constants', Constants],
  ['materials', Materials],
  ['cvars', Cvars],
  ['mech-profile', MechProfile],
  ['driveline', Driveline],
  ['terrain-contact', TerrainContact],
  ['damage-model', DamageModel],
  ['jump-predictor', JumpPredictor],
  ['tire-model', TireModel],
  ['world-step', WorldStep],
  ['state-fields', StateFields],
  ['route-model', RouteModel],
  ['physics', Physics],
  ['config', Config],
  ['parts-data', PartsData],
  ['part-hooks', PartHooks],
  ['ai', Ai],
  ['route-bake', RouteBake],
  ['ai-corridor', AiCorridor],
  ['ai-line-planner', AiLinePlanner],
  ['ai-boost-policy', AiBoostPolicy],
  ['ai-driver-profile', AiDriverProfile],
  ['ai-behavior-context', AiBehaviorContext],
  ['ai-skill', AiSkill],
  ['ai-maneuver', AiManeuver],
  ['transient-model', TransientModel],
  ['ai-race-pressure', AiRacePressure],
  ['track', TrackModule],
  ['structures', Structures],
  ['dummy-cars', DummyCars],
  ['flag-poles', FlagPoles],
  ['light-posts', LightPosts],
  ['flood-water', FloodWater],
  ['height-codec', HeightCodec],
  ['race-extras', RaceExtras],
  ['race-extrapolator', RaceExtrapolator],
];

// Two FNV-1a lanes with different seeds give a 64-bit digest.
function makeHasher() {
  let a = 0x811c9dc5;
  let b = 0x01000193 ^ 0x5bd1e995;
  const byte = (x) => {
    a = Math.imul(a ^ x, 0x01000193) >>> 0;
    b = Math.imul(b ^ x, 0x01000193 + 0x2c) >>> 0;
  };
  const str = (s) => {
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      byte(c & 0xff);
      byte(c >>> 8);
    }
    byte(0xfe);
  };
  return { str, hex: () => a.toString(16).padStart(8, '0') + b.toString(16).padStart(8, '0') };
}

function fnSource(fn) {
  // Same file bytes in every engine; normalize line endings and trailing spaces anyway.
  return Function.prototype.toString.call(fn).replace(/\r\n?/g, '\n').replace(/[ \t]+\n/g, '\n');
}

function numberText(v) {
  if (Number.isNaN(v)) return 'NaN';
  if (!Number.isFinite(v)) return v > 0 ? 'Inf' : '-Inf';
  // 12 significant digits: identical decimal text in every engine.
  return Object.is(v, -0) ? '0' : Number(v.toPrecision(12)).toString();
}

function hashValue(h, v, seen) {
  if (v === null) { h.str('n'); return; }
  const t = typeof v;
  if (t === 'undefined') { h.str('u'); return; }
  if (t === 'number') { h.str(`#${numberText(v)}`); return; }
  if (t === 'string') { h.str(`s${v}`); return; }
  if (t === 'boolean') { h.str(v ? 'T' : 'F'); return; }
  if (t === 'bigint') { h.str(`b${v.toString()}`); return; }
  if (t === 'function') { h.str(`f${fnSource(v)}`); return; }
  if (t === 'symbol') { h.str(`y${String(v.description || '')}`); return; }
  if (seen.has(v)) { h.str('<cycle>'); return; }
  seen.add(v);
  if (Array.isArray(v) || ArrayBuffer.isView(v)) {
    h.str(`[${v.length}`);
    for (let i = 0; i < v.length; i++) hashValue(h, v[i], seen);
    h.str(']');
  } else if (v instanceof Set) {
    h.str('Set');
    hashValue(h, [...v].map(String).sort(), seen);
  } else if (v instanceof Map) {
    h.str('Map');
    const keys = [...v.keys()].map(String).sort();
    for (const k of keys) { h.str(k); hashValue(h, v.get(k), seen); }
  } else {
    h.str('{');
    for (const k of Object.keys(v).sort()) {
      h.str(k);
      hashValue(h, v[k], seen);
    }
    h.str('}');
  }
  seen.delete(v);
}

function hashModule(h, name, ns) {
  h.str(`module:${name}`);
  for (const key of Object.keys(ns).sort()) {
    if (MUTABLE_EXPORTS.has(key) || LIVE_DATA_EXPORTS.has(key)) continue;
    h.str(key);
    hashValue(h, ns[key], new Set());
  }
}

// Module bindings never change after load, so their hashes are computed once.
let moduleHashes = null;

/**
 * Per-part breakdown, so a mismatch report can name what differs.
 */
export function simCompatComponents() {
  if (!moduleHashes) {
    moduleHashes = {};
    for (const [name, ns] of RULE_MODULES) {
      const h = makeHasher();
      hashModule(h, name, ns);
      moduleHashes[name] = h.hex();
    }
  }
  const out = { ...moduleHashes };
  const p = makeHasher();
  hashValue(p, PartsData.PARTS_CATALOG, new Set());
  out.parts = p.hex();
  const t = makeHasher();
  hashValue(t, getAllTemplates(), new Set());
  out.templates = t.hex();
  return out;
}

/**
 * The engine compatibility hash: `v<protocol>-<revision>-<16 hex>`.
 * Recomputed on every call (a few milliseconds) so a Garage Studio template or part
 * reload on the server is picked up at once.
 */
export function getSimCompatHash(protocolVersion) {
  const parts = simCompatComponents();
  const h = makeHasher();
  h.str(String(protocolVersion));
  h.str(PHYSICS_REVISION);
  for (const key of Object.keys(parts).sort()) h.str(`${key}=${parts[key]}`);
  return `v${protocolVersion}-${PHYSICS_REVISION}-${h.hex()}`;
}
