// Simulation compatibility hash for the physics-return branch.
// Isomorphic: no window, document or Node APIs.

import * as Constants from './constants.js';
import * as JumpPredictor from './jump-predictor.js';
import * as WorldStep from './world-step.js';
import * as StateFields from './state-fields.js';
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
import * as HeightCodec from '../height-codec.js';
import * as RaceExtras from '../race-extras.js';
import * as RaceExtrapolator from '../race-extrapolator.js';
import * as Archetypes from '../archetype-templates.js';
import { getAllTemplates } from '../vehicle-templates.js';
import { PHYSICS_REVISION } from './constants.js';

export { PHYSICS_REVISION };

const RULE_MODULES = [
  ['constants', Constants],
  ['jump-predictor', JumpPredictor],
  ['world-step', WorldStep],
  ['state-fields', StateFields],
  ['physics', Physics],
  ['config', Config],
  ['parts-data', PartsData],
  ['part-hooks', PartHooks],
  ['ai', Ai],
  ['track', TrackModule],
  ['structures', Structures],
  ['dummy-cars', DummyCars],
  ['flag-poles', FlagPoles],
  ['light-posts', LightPosts],
  ['height-codec', HeightCodec],
  ['race-extras', RaceExtras],
  ['race-extrapolator', RaceExtrapolator],
  ['archetype-templates', Archetypes],
];

function makeHasher() {
  let a = 0x811c9dc5;
  let b = 0x01000193;
  return {
    str(s) {
      const text = String(s);
      for (let i = 0; i < text.length; i++) {
        const c = text.charCodeAt(i);
        a ^= c;
        a = Math.imul(a, 0x01000193);
        b ^= c + i;
        b = Math.imul(b, 0x811c9dc5);
      }
    },
    hex() {
      return ((a >>> 0).toString(16).padStart(8, '0') + (b >>> 0).toString(16).padStart(8, '0')).slice(0, 16);
    },
  };
}

function hashValue(h, value, seen) {
  if (value == null) {
    h.str('null');
    return;
  }
  const t = typeof value;
  if (t === 'function') {
    h.str(Function.prototype.toString.call(value));
    return;
  }
  if (t !== 'object') {
    h.str(t + ':' + String(value));
    return;
  }
  if (seen.has(value)) {
    h.str('cycle');
    return;
  }
  seen.add(value);
  if (Array.isArray(value)) {
    h.str('arr' + value.length);
    for (const item of value) hashValue(h, item, seen);
    return;
  }
  const keys = Object.keys(value).sort();
  h.str('obj' + keys.length);
  for (const key of keys) {
    h.str(key);
    hashValue(h, value[key], seen);
  }
}

export function simCompatComponents() {
  const out = {};
  for (const [name, ns] of RULE_MODULES) {
    const h = makeHasher();
    hashValue(h, ns, new Set());
    out[name] = h.hex();
  }
  const p = makeHasher();
  hashValue(p, PartsData.PARTS_CATALOG, new Set());
  out.parts = p.hex();
  const t = makeHasher();
  hashValue(t, getAllTemplates(), new Set());
  out.templates = t.hex();
  return out;
}

export function getSimCompatHash(protocolVersion) {
  const parts = simCompatComponents();
  const h = makeHasher();
  h.str(String(protocolVersion));
  h.str(PHYSICS_REVISION);
  for (const key of Object.keys(parts).sort()) h.str(`${key}=${parts[key]}`);
  return `v${protocolVersion}-${PHYSICS_REVISION}-${h.hex()}`;
}
