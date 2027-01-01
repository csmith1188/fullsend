// Safe, syntax-validated patcher for map entries inside public/src/track-data.js
// and MAP_PAR_TIMES inside routes/api.js.

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { normalizeStructureDef } from '../../public/src/structures.js';
import { normalizeDummyCarDef } from '../../public/src/dummy-cars.js';
import { normalizeFlagPoleDef } from '../../public/src/flag-poles.js';
import { normalizeLightPostDef } from '../../public/src/light-posts.js';
import { normalizeSoundEmitterDef } from '../../public/src/sound-emitters.js';
import { copyDoodadMeta, ensureMapDoodads, normalizeCameraDef, normalizeWeatherController } from '../../public/src/doodads.js';
import { normalizePoiZone } from '../../public/src/world-pois.js';
import { normalizeTriggerGates } from '../../public/src/trigger-gates.js';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const TRACK_DATA_PATH = path.join(ROOT, 'public', 'src', 'track-data.js');
const API_ROUTES_PATH = path.join(ROOT, 'routes', 'api.js');

/**
 * Scan JS source from `startIdx` (pointing at an opening delimiter `{` or `[`)
 * and return the index of the matching closing delimiter, respecting strings and comments.
 */
function findMatchingDelimiter(src, startIdx, openCh, closeCh) {
  let depth = 0;
  let i = startIdx;
  const len = src.length;
  while (i < len) {
    const ch = src[i];
    const next = src[i + 1];

    // Single-line comment
    if (ch === '/' && next === '/') {
      i += 2;
      while (i < len && src[i] !== '\n') i++;
      continue;
    }
    // Block comment
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < len && !(src[i] === '*' && src[i + 1] === '/')) i++;
      i += 2;
      continue;
    }
    // Strings
    if (ch === '\'' || ch === '"' || ch === '`') {
      const quote = ch;
      i++;
      while (i < len) {
        if (src[i] === '\\') {
          i += 2;
          continue;
        }
        if (src[i] === quote) {
          i++;
          break;
        }
        i++;
      }
      continue;
    }

    if (ch === openCh) depth++;
    else if (ch === closeCh) {
      depth--;
      if (depth === 0) return i;
    }
    i++;
  }
  return -1;
}

/**
 * Locate the `{ ... }` range of the map object with `id: '<mapId>'` inside `export const MAPS = [...]`.
 */
function findMapObjectRange(src, mapId) {
  const mapsMarker = /export\s+const\s+MAPS\s*=\s*\[/;
  const match = mapsMarker.exec(src);
  if (!match) {
    throw new Error('Could not find `export const MAPS = [` in public/src/track-data.js');
  }
  const arrayStart = match.index + match[0].length - 1;
  const arrayEnd = findMatchingDelimiter(src, arrayStart, '[', ']');
  if (arrayEnd < 0) {
    throw new Error('Could not find closing `]` for MAPS array');
  }

  let i = arrayStart + 1;
  while (i < arrayEnd) {
    const ch = src[i];
    const next = src[i + 1];
    if (ch === '/' && next === '/') {
      while (i < arrayEnd && src[i] !== '\n') i++;
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < arrayEnd && !(src[i] === '*' && src[i + 1] === '/')) i++;
      i += 2;
      continue;
    }
    if (ch === '{') {
      const objEnd = findMatchingDelimiter(src, i, '{', '}');
      if (objEnd < 0 || objEnd > arrayEnd) break;
      const objText = src.slice(i, objEnd + 1);
      const idMatch = objText.match(/(?:\bid|["']id["'])\s*:\s*['"]([^'"]+)['"]/);
      if (idMatch && idMatch[1] === mapId) {
        return { start: i, end: objEnd };
      }
      i = objEnd + 1;
      continue;
    }
    i++;
  }
  return null;
}

/**
 * Parse top-level property ranges inside a JS object literal string `{ ... }`.
 * Returns a Map<propName, { keyStart, valStart, valEnd }>.
 */
function parseTopLevelProps(objSrc) {
  const props = new Map();
  let i = 1; // skip leading '{'
  const end = objSrc.length - 1; // before trailing '}'

  const skipWSAndComments = () => {
    while (i < end) {
      const ch = objSrc[i];
      const next = objSrc[i + 1];
      if (/\s/.test(ch)) {
        i++;
      } else if (ch === '/' && next === '/') {
        i += 2;
        while (i < end && objSrc[i] !== '\n') i++;
      } else if (ch === '/' && next === '*') {
        i += 2;
        while (i < end && !(objSrc[i] === '*' && objSrc[i + 1] === '/')) i++;
        i += 2;
      } else {
        break;
      }
    }
  };

  while (i < end) {
    skipWSAndComments();
    if (i >= end) break;
    if (objSrc[i] === ',') {
      i++;
      continue;
    }

    const keyStart = i;
    let keyName = '';
    if (objSrc[i] === '\'' || objSrc[i] === '"') {
      const q = objSrc[i++];
      while (i < end && objSrc[i] !== q) {
        if (objSrc[i] === '\\') i++;
        keyName += objSrc[i++];
      }
      i++;
    } else if (/[A-Za-z_$]/.test(objSrc[i])) {
      while (i < end && /[A-Za-z0-9_$]/.test(objSrc[i])) {
        keyName += objSrc[i++];
      }
    } else {
      // Unexpected token; bail safely
      i++;
      continue;
    }

    skipWSAndComments();
    if (objSrc[i] !== ':') continue;
    i++; // skip ':'
    skipWSAndComments();

    const valStart = i;
    let depthParen = 0;
    let depthBrace = 0;
    let depthBracket = 0;

    while (i < end) {
      const ch = objSrc[i];
      const next = objSrc[i + 1];

      if (ch === '/' && next === '/') {
        i += 2;
        while (i < end && objSrc[i] !== '\n') i++;
        continue;
      }
      if (ch === '/' && next === '*') {
        i += 2;
        while (i < end && !(objSrc[i] === '*' && objSrc[i + 1] === '/')) i++;
        i += 2;
        continue;
      }
      if (ch === '\'' || ch === '"' || ch === '`') {
        const q = ch;
        i++;
        while (i < end) {
          if (objSrc[i] === '\\') {
            i += 2;
            continue;
          }
          if (objSrc[i] === q) {
            i++;
            break;
          }
          i++;
        }
        continue;
      }

      if (ch === '(') depthParen++;
      else if (ch === ')') depthParen--;
      else if (ch === '{') depthBrace++;
      else if (ch === '}') depthBrace--;
      else if (ch === '[') depthBracket++;
      else if (ch === ']') depthBracket--;
      else if (ch === ',' && depthParen === 0 && depthBrace === 0 && depthBracket === 0) {
        break;
      }
      i++;
    }

    // Trim trailing whitespace/comments from value range
    let valEnd = i;
    while (valEnd > valStart && /\s/.test(objSrc[valEnd - 1])) valEnd--;

    props.set(keyName, { keyStart, valStart, valEnd });
    if (objSrc[i] === ',') i++;
  }

  return props;
}

function formatBindings(bindings) {
  if (!Array.isArray(bindings) || bindings.length === 0) return '';
  const items = bindings.map((b) => {
    const conds = Array.isArray(b.conditions) && b.conditions.length
      ? `, conditions: [${b.conditions.map((c) => `{ field: ${formatString(c.field)}, op: ${formatString(c.op)}, value: ${roundNum(c.value, 2)} }`).join(', ')}]`
      : '';
    const settings = b.settings && Object.keys(b.settings).length
      ? `, settings: { ${Object.entries(b.settings).map(([k, v]) => `${k}: ${typeof v === 'string' ? formatString(v) : roundNum(v, 2)}`).join(', ')} }`
      : '';
    return `{ gateId: ${formatString(b.gateId)}, who: ${formatString(b.who)}, output: ${formatString(b.output)}, action: ${formatString(b.action)}${conds}${settings} }`;
  });
  return `, bindings: [${items.join(', ')}]`;
}

function formatDoodadMeta(src, kind) {
  const n = copyDoodadMeta(src, {}, kind);
  const id = n.id ? `, id: ${formatString(n.id)}` : '';
  return `${id}${formatBindings(n.bindings)}`;
}

function formatString(str) {
  return `'${String(str ?? '').replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
}

function roundNum(n, digits = 3) {
  const num = Number(n);
  if (!Number.isFinite(num)) return 0;
  const f = 10 ** digits;
  return Math.round(num * f) / f;
}

function formatPointObj(p) {
  const fields = [`x: ${roundNum(p.x, 1)}`, `y: ${roundNum(p.y, 1)}`];
  if (p.halfWidth !== undefined && p.halfWidth !== null && Number.isFinite(Number(p.halfWidth))) {
    fields.push(`halfWidth: ${roundNum(p.halfWidth, 1)}`);
  }
  if (p.wallOffset !== undefined && p.wallOffset !== null && Number.isFinite(Number(p.wallOffset))) {
    fields.push(`wallOffset: ${roundNum(p.wallOffset, 1)}`);
  }
  if (p.terrainMix !== undefined && p.terrainMix !== null && Number.isFinite(Number(p.terrainMix))) {
    fields.push(`terrainMix: ${roundNum(Math.max(0, Math.min(1, Number(p.terrainMix))), 2)}`);
  }
  if (Number(p.bank) > 0) {
    fields.push(`bank: ${roundNum(Math.min(16, Number(p.bank)), 1)}`);
  }
  return `{ ${fields.join(', ')} }`;
}

function formatControlPoints(points, indent = '    ') {
  if (!Array.isArray(points) || points.length === 0) return '[]';
  const lines = points.map((p) => `${indent}  ${formatPointObj(p)},`);
  return `[\n${lines.join('\n')}\n${indent}]`;
}

// Editor-only road grading settings (kept in step with public/road-grade.js serializeGrade).
function formatGrade(g) {
  if (!g || typeof g !== 'object') return null;
  const clampN = (v, lo, hi, d) => (Number.isFinite(Number(v)) ? Math.max(lo, Math.min(hi, Number(v))) : d);
  const fields = [];
  if (g.smooth) fields.push('smooth: true');
  const strength = clampN(g.smoothStrength, 0, 1, 0.5);
  if (strength !== 0.5) fields.push(`smoothStrength: ${roundNum(strength, 2)}`);
  if (g.bank) fields.push('bank: true');
  const cut = clampN(g.cutDepth, 0, 20, 0);
  if (cut > 0) fields.push(`cutDepth: ${roundNum(cut, 1)}`);
  const taper = clampN(g.cutTaper, 0, 160, 0);
  if (taper > 0) fields.push(`cutTaper: ${Math.round(taper)}`);
  return fields.length ? `{ ${fields.join(', ')} }` : null;
}

function formatStamped(st) {
  if (!st || typeof st !== 'object') return null;
  const cut = Math.max(0, Math.min(20, Number(st.cutDepth) || 0));
  const strength = Math.max(0, Math.min(1, Number(st.smoothStrength) || 0));
  return `{ cutDepth: ${roundNum(cut, 1)}, smooth: ${Boolean(st.smooth)}, smoothStrength: ${roundNum(strength, 2)} }`;
}

function formatDanger(v) {
  const n = Number(v);
  return Number.isFinite(n) ? roundNum(Math.max(0, Math.min(1, n)), 2) : 0;
}

const formatRow = (row) => `[${row.map((v) => String(Number.isFinite(Number(v)) ? Number(v) : 0)).join(', ')}]`;

function formatBuildRows(builds, inner) {
  const keys = Object.keys(builds || {});
  const lines = keys.map((k) => `${inner}  ${k}: [${(builds[k] || []).map(formatRow).join(', ')}],`);
  return `{\n${lines.join('\n')}\n${inner}}`;
}

/**
 * Baked AI route costs (public/src/route-bake.js) as a JS literal: one segment row per line,
 * one line of rows per archetype build.
 */
export function formatRouteBake(bake, indent = '      ') {
  if (!bake || typeof bake !== 'object') return null;
  const inner = `${indent}  `;
  const rows = (list) => `[\n${(list || []).map((r) => `${inner}  ${formatRow(r)},`).join('\n')}\n${inner}]`;
  const flat = (obj) => `{ ${Object.entries(obj || {}).map(([k, v]) => `${k}: ${Number(v) || 0}`).join(', ')} }`;
  const lines = [
    `${inner}v: ${Number(bake.v) || 0},`,
    `${inner}key: ${formatString(bake.key)},`,
    `${inner}segs: ${rows(bake.segs)},`,
    `${inner}main: ${rows(bake.main)},`,
    `${inner}builds: ${formatBuildRows(bake.builds, inner)},`,
    `${inner}mainBuilds: ${formatBuildRows(bake.mainBuilds, inner)},`,
    `${inner}diff: ${flat(bake.diff)},`,
    `${inner}mainDiff: ${flat(bake.mainDiff)},`,
  ];
  return `{\n${lines.join('\n')}\n${indent}}`;
}

function formatBranches(branches, indent = '    ') {
  if (!Array.isArray(branches) || branches.length === 0) return '[]';
  const items = branches.map((b) => {
    const inner = `${indent}    `;
    const props = [];
    const mix = Number.isFinite(Number(b.terrainMix))
      ? Math.max(0, Math.min(1, Number(b.terrainMix)))
      : (b.rocky ? 0.9 : (b.surface === 'PAVEMENT' ? 0.0 : (b.surface === 'DIRT_TRACK' ? 0.35 : 0.65)));
    props.push(`${inner}terrainMix: ${roundNum(mix, 2)},`);
    props.push(`${inner}surface: ${formatString(mix < 0.25 ? 'PAVEMENT' : (mix <= 0.75 ? 'DIRT_TRACK' : 'DIRT'))},`);
    props.push(`${inner}halfWidth: ${roundNum(b.halfWidth ?? 26, 1)},`);
    props.push(`${inner}wallOffset: ${roundNum(b.wallOffset ?? 44, 1)},`);
    if (mix >= 0.75) props.push(`${inner}rocky: true,`);
    if (b.windingLow) props.push(`${inner}windingLow: true,`);
    if (Number.isFinite(Number(b.crestHeight)) && Number(b.crestHeight) !== 0) {
      props.push(`${inner}crestHeight: ${roundNum(b.crestHeight, 2)},`);
    }
    const gradeSrc = formatGrade(b.grade);
    if (gradeSrc) props.push(`${inner}grade: ${gradeSrc},`);
    const stampedSrc = formatStamped(b.stamped);
    if (stampedSrc) props.push(`${inner}stamped: ${stampedSrc},`);
    if (formatDanger(b.danger) > 0) props.push(`${inner}danger: ${formatDanger(b.danger)},`);
    const ptsLines = (b.points || []).map(
      (p) => `${inner}  ${formatPointObj(p)},`
    );
    props.push(`${inner}points: [\n${ptsLines.join('\n')}\n${inner}],`);
    const bakeSrc = formatRouteBake(b.bake, inner);
    if (bakeSrc) props.push(`${inner}bake: ${bakeSrc},`);
    return `${indent}  {\n${props.join('\n')}\n${indent}  },`;
  });
  return `[\n${items.join('\n')}\n${indent}]`;
}

function formatPitStrips(pitStrips, indent = '    ') {
  if (!Array.isArray(pitStrips) || pitStrips.length === 0) return '[]';
  const lines = pitStrips.map((p) => {
    const fields = [
      `tStart: ${roundNum(p.tStart, 4)}`,
      `tEnd: ${roundNum(p.tEnd, 4)}`,
      `lateral: ${roundNum(p.lateral, 1)}`,
      `halfWid: ${roundNum(p.halfWid ?? 9, 1)}`,
    ];
    if (Number.isInteger(p.branchIdx) && p.branchIdx >= 0) {
      fields.push(`branchIdx: ${p.branchIdx}`);
    }
    return `${indent}  { ${fields.join(', ')} },`;
  });
  return `[\n${lines.join('\n')}\n${indent}]`;
}

function formatStructures(structures, indent = '    ') {
  if (!Array.isArray(structures) || structures.length === 0) return '[]';
  const lines = structures.map((s) => {
    const n = normalizeStructureDef(s);
    const fields = [
      `x: ${roundNum(n.x, 1)}`,
      `y: ${roundNum(n.y, 1)}`,
      `width: ${roundNum(n.width, 1)}`,
      `depth: ${roundNum(n.depth, 1)}`,
      `angle: ${roundNum(n.angle, 3)}`,
      `height: ${roundNum(n.height, 1)}`,
      `peakHeight: ${roundNum(n.peakHeight, 1)}`,
      `ridgePos: ${roundNum(n.ridgePos, 3)}`,
      `wallTexture: ${formatString(n.wallTexture)}`,
      `roofTexture: ${formatString(n.roofTexture)}`,
    ];
    const wallEntries = Object.entries(n.walls).map(([side, w]) => {
      const parts = [];
      if (w.texture) parts.push(`texture: ${formatString(w.texture)}`);
      if (w.fit) parts.push('fit: true');
      return `${side}: { ${parts.join(', ')} }`;
    });
    if (wallEntries.length) fields.push(`walls: { ${wallEntries.join(', ')} }`);
    fields.push(`texScale: ${roundNum(n.texScale, 1)}`);
    if (n.foundationHeight > 0) {
      fields.push(`foundationHeight: ${roundNum(n.foundationHeight, 1)}`);
      fields.push(`foundationTexture: ${formatString(n.foundationTexture)}`);
    }
    const meta = formatDoodadMeta(s, 'structure');
    return `${indent}  { ${fields.join(', ')}${meta} },`;
  });
  return `[\n${lines.join('\n')}\n${indent}]`;
}

function formatDummyCars(cars, indent = '    ') {
  if (!Array.isArray(cars) || cars.length === 0) return '[]';
  const lines = cars.map((c) => {
    const n = normalizeDummyCarDef(c);
    const fields = [
      `x: ${roundNum(n.x, 1)}`,
      `y: ${roundNum(n.y, 1)}`,
      `angle: ${roundNum(n.angle, 1)}`,
      `vehicle: ${formatString(n.vehicle)}`,
    ];
    if (n.color) fields.push(`color: [${n.color.join(', ')}]`);
    return `${indent}  { ${fields.join(', ')}${formatDoodadMeta(c, 'dummyCar')} },`;
  });
  return `[\n${lines.join('\n')}\n${indent}]`;
}

function formatFlagPoles(poles, indent = '    ') {
  if (!Array.isArray(poles) || poles.length === 0) return '[]';
  const lines = poles.map((p) => {
    const n = normalizeFlagPoleDef(p);
    const fields = [
      `x: ${roundNum(n.x, 1)}`,
      `y: ${roundNum(n.y, 1)}`,
      `angle: ${roundNum(n.angle, 1)}`,
      `height: ${roundNum(n.height, 1)}`,
      `image: ${formatString(n.image)}`,
    ];
    return `${indent}  { ${fields.join(', ')}${formatDoodadMeta(p, 'flagPole')} },`;
  });
  return `[\n${lines.join('\n')}\n${indent}]`;
}

function formatLightPosts(posts, indent = '    ') {
  if (!Array.isArray(posts) || posts.length === 0) return '[]';
  const lines = posts.map((p) => {
    const n = normalizeLightPostDef(p);
    const fields = [
      `x: ${roundNum(n.x, 1)}`,
      `y: ${roundNum(n.y, 1)}`,
      `angle: ${roundNum(n.angle, 1)}`,
      `imagePitch: ${roundNum(n.imagePitch, 1)}`,
      `height: ${roundNum(n.height, 1)}`,
      `image: ${formatString(n.image)}`,
      `lightAngle: ${roundNum(n.lightAngle, 1)}`,
      `lightPitch: ${roundNum(n.lightPitch, 1)}`,
      `lightArea: ${roundNum(n.lightArea, 1)}`,
      `lightStrength: ${roundNum(n.lightStrength, 2)}`,
      `nightOnly: ${n.nightOnly ? 'true' : 'false'}`,
    ];
    return `${indent}  { ${fields.join(', ')}${formatDoodadMeta(p, 'lightPost')} },`;
  });
  return `[\n${lines.join('\n')}\n${indent}]`;
}

function formatSoundEmitters(emitters, indent = '    ') {
  if (!Array.isArray(emitters) || emitters.length === 0) return '[]';
  const lines = emitters.map((e) => {
    const n = normalizeSoundEmitterDef(e);
    const fields = [
      `x: ${roundNum(n.x, 1)}`,
      `y: ${roundNum(n.y, 1)}`,
      `distance: ${roundNum(n.distance, 0)}`,
      `volume: ${roundNum(n.volume, 2)}`,
      `sound: ${formatString(n.sound)}`,
      `startOn: ${n.startOn ? 'true' : 'false'}`,
      `looping: ${n.looping ? 'true' : 'false'}`,
    ];
    return `${indent}  { ${fields.join(', ')}${formatDoodadMeta(e, 'soundEmitter')} },`;
  });
  return `[\n${lines.join('\n')}\n${indent}]`;
}

export function formatPoiZones(zones, indent = '    ') {
  if (!Array.isArray(zones) || zones.length === 0) return '[]';
  const lines = zones.map((z) => {
    const n = normalizePoiZone(z);
    return `${indent}  { id: ${formatString(n.id)}, place: ${formatString(n.place)}, x: ${n.x}, y: ${n.y}, radius: ${n.radius}, marker: ${n.marker}, color: ${formatString(n.color)} },`;
  });
  return `[\n${lines.join('\n')}\n${indent}]`;
}

function formatCameras(cameras, indent = '    ') {
  if (!Array.isArray(cameras) || cameras.length === 0) return '[]';
  const lines = cameras.map((c, i) => {
    const n = normalizeCameraDef(c, `camera-${i + 1}`);
    const fields = [
      `id: ${formatString(n.id)}`,
      `x: ${roundNum(n.x, 1)}`,
      `y: ${roundNum(n.y, 1)}`,
      `z: ${roundNum(n.z, 1)}`,
      `angle: ${roundNum(n.angle, 4)}`,
      `pitchY: ${roundNum(n.pitchY, 1)}`,
    ];
    return `${indent}  { ${fields.join(', ')}${formatBindings(n.bindings)} },`;
  });
  return `[\n${lines.join('\n')}\n${indent}]`;
}

function formatTriggerGates(gates, indent = '    ') {
  const list = normalizeTriggerGates(gates);
  if (!list.length) return '[]';
  const lines = list.map((g) => {
    const pts = g.points.map((p) => `{ x: ${roundNum(p.x, 1)}, y: ${roundNum(p.y, 1)} }`).join(', ');
    return `${indent}  { id: ${formatString(g.id)}, name: ${formatString(g.name)}, points: [${pts}] },`;
  });
  return `[\n${lines.join('\n')}\n${indent}]`;
}

function formatWeatherController(ctrl) {
  const n = normalizeWeatherController(ctrl);
  return `{ id: ${formatString(n.id)}${formatBindings(n.bindings)} }`;
}

/**
 * Validate ESM syntax via `node --input-type=module --check` without writing temp files.
 */
export function validateEsmSyntax(sourceText) {
  const res = spawnSync(process.execPath, ['--input-type=module', '--check'], {
    input: sourceText,
    encoding: 'utf8',
  });
  if (res.status !== 0) {
    throw new Error(`Generated track-data.js failed syntax check:\n${res.stderr || res.stdout}`);
  }
}

/**
 * Patch an existing game map inside public/src/track-data.js and sync MAP_PAR_TIMES in routes/api.js.
 */
export function patchGameMapInTrackData(mapId, updates) {
  const src = fs.readFileSync(TRACK_DATA_PATH, 'utf8');
  const range = findMapObjectRange(src, mapId);
  if (!range) {
    throw new Error(`Map '${mapId}' not found in public/src/track-data.js`);
  }

  let objSrc = src.slice(range.start, range.end + 1);

  const formattedEntries = [];
  if (typeof updates.cup === 'string') formattedEntries.push(['cup', formatString(updates.cup)]);
  if (typeof updates.name === 'string') formattedEntries.push(['name', formatString(updates.name)]);
  if (typeof updates.badge === 'string') formattedEntries.push(['badge', formatString(updates.badge)]);
  if (typeof updates.subtitle === 'string') formattedEntries.push(['subtitle', formatString(updates.subtitle)]);
  if (Number.isFinite(Number(updates.size))) formattedEntries.push(['size', String(Math.round(Number(updates.size)))]);
  if (Number.isFinite(Number(updates.laps))) formattedEntries.push(['laps', String(Math.max(1, Math.round(Number(updates.laps))))]);
  if (Number.isFinite(Number(updates.maxHeight))) formattedEntries.push(['maxHeight', String(roundNum(updates.maxHeight, 2))]);
  if (updates.heightEncoding === 'rg16') formattedEntries.push(['heightEncoding', formatString('rg16')]);
  if (Number.isFinite(Number(updates.trackHalfWidth))) formattedEntries.push(['trackHalfWidth', String(roundNum(updates.trackHalfWidth, 1))]);
  if (Number.isFinite(Number(updates.wallOffset))) formattedEntries.push(['wallOffset', String(roundNum(updates.wallOffset, 1))]);
  if (Number.isFinite(Number(updates.wallHeight))) {
    const wallH = roundNum(Math.max(0, Math.min(40, Number(updates.wallHeight))), 1);
    if (Math.abs(wallH - 7.5) > 1e-6 || parseTopLevelProps(objSrc).has('wallHeight')) {
      formattedEntries.push(['wallHeight', String(wallH)]);
    }
  }
  if (Number.isFinite(Number(updates.parTime))) formattedEntries.push(['parTime', String(roundNum(updates.parTime, 1))]);
  {
    // An object reset to defaults overwrites a stale entry with null.
    const gradeSrc = formatGrade(updates.grade);
    if (gradeSrc || (updates.grade && typeof updates.grade === 'object')) formattedEntries.push(['grade', gradeSrc || 'null']);
    const stampedSrc = formatStamped(updates.stamped);
    if (stampedSrc) formattedEntries.push(['stamped', stampedSrc]);
  }
  if (updates.mainDanger !== undefined
    && (formatDanger(updates.mainDanger) > 0 || parseTopLevelProps(objSrc).has('mainDanger'))) {
    formattedEntries.push(['mainDanger', String(formatDanger(updates.mainDanger))]);
  }
  if (Array.isArray(updates.controlPoints)) formattedEntries.push(['controlPoints', formatControlPoints(updates.controlPoints)]);
  if (Array.isArray(updates.branches)) formattedEntries.push(['branches', formatBranches(updates.branches)]);
  if (Array.isArray(updates.pitStrips)) formattedEntries.push(['pitStrips', formatPitStrips(updates.pitStrips)]);
  if (Array.isArray(updates.structures)) formattedEntries.push(['structures', formatStructures(updates.structures)]);
  if (Array.isArray(updates.dummyCars)) formattedEntries.push(['dummyCars', formatDummyCars(updates.dummyCars)]);
  if (Array.isArray(updates.flagPoles)) formattedEntries.push(['flagPoles', formatFlagPoles(updates.flagPoles)]);
  if (Array.isArray(updates.lightPosts)) formattedEntries.push(['lightPosts', formatLightPosts(updates.lightPosts)]);
  if (Array.isArray(updates.soundEmitters)) formattedEntries.push(['soundEmitters', formatSoundEmitters(updates.soundEmitters)]);
  // Only Cedar Valley uses POI zones, so a race map gets the key only when it has some.
  if (Array.isArray(updates.poiZones) && (updates.poiZones.length || parseTopLevelProps(objSrc).has('poiZones'))) {
    formattedEntries.push(['poiZones', formatPoiZones(updates.poiZones)]);
  }
  if (Array.isArray(updates.cameras) || Array.isArray(updates.triggerGates) || updates.weatherController) {
    ensureMapDoodads(updates);
  }
  if (Array.isArray(updates.cameras)) formattedEntries.push(['cameras', formatCameras(updates.cameras)]);
  if (Array.isArray(updates.triggerGates)) formattedEntries.push(['triggerGates', formatTriggerGates(updates.triggerGates)]);
  if (updates.weatherController) formattedEntries.push(['weatherController', formatWeatherController(updates.weatherController)]);

  // Apply replacements one at a time (re-parsing offsets each step keeps positions exact)
  for (const [key, formattedVal] of formattedEntries) {
    const props = parseTopLevelProps(objSrc);
    if (props.has(key)) {
      const { valStart, valEnd } = props.get(key);
      objSrc = objSrc.slice(0, valStart) + formattedVal + objSrc.slice(valEnd);
    } else {
      // Insert before closing brace
      const insertPos = objSrc.lastIndexOf('}');
      const before = objSrc.slice(0, insertPos).trimEnd();
      const needsComma = !before.endsWith(',') && !before.endsWith('{');
      objSrc = `${before}${needsComma ? ',' : ''}\n    ${key}: ${formattedVal},\n  }`;
    }
  }

  const updatedSrc = src.slice(0, range.start) + objSrc + src.slice(range.end + 1);
  validateEsmSyntax(updatedSrc);
  fs.writeFileSync(TRACK_DATA_PATH, updatedSrc, 'utf8');

  let parTimeSynced = false;
  if (Number.isFinite(Number(updates.parTime))) {
    parTimeSynced = syncRouteParTime(mapId, roundNum(updates.parTime, 1));
  }

  return { trackDataPath: TRACK_DATA_PATH, parTimeSynced };
}

/** Set (or insert) one top-level property of a JS object literal string. */
function setObjectProp(objSrc, key, formattedVal, propIndent) {
  const props = parseTopLevelProps(objSrc);
  if (props.has(key)) {
    const { valStart, valEnd } = props.get(key);
    return objSrc.slice(0, valStart) + formattedVal + objSrc.slice(valEnd);
  }
  const insertPos = objSrc.lastIndexOf('}');
  const before = objSrc.slice(0, insertPos).trimEnd();
  const closeIndent = propIndent.slice(0, Math.max(0, propIndent.length - 2));
  const needsComma = !before.endsWith(',') && !before.endsWith('{');
  return `${before}${needsComma ? ',' : ''}\n${propIndent}${key}: ${formattedVal},\n${closeIndent}}`;
}

/**
 * Write baked route costs (and optionally danger values) into a map's branches in
 * public/src/track-data.js without reformatting anything else in the branch objects.
 * `bakes[i]` / `dangers[i]` go to branch i (undefined leaves it alone); `mainDanger` sets the map's.
 */
export function patchRouteBakesInTrackData(mapId, { bakes = [], dangers = [], mainDanger } = {}) {
  const src = fs.readFileSync(TRACK_DATA_PATH, 'utf8');
  const range = findMapObjectRange(src, mapId);
  if (!range) throw new Error(`Map '${mapId}' not found in public/src/track-data.js`);
  let objSrc = src.slice(range.start, range.end + 1);

  const props = parseTopLevelProps(objSrc);
  if (props.has('branches')) {
    const { valStart, valEnd } = props.get('branches');
    let arr = objSrc.slice(valStart, valEnd);
    const out = [];
    let i = 1;
    let last = 0;
    let idx = 0;
    while (i < arr.length) {
      if (arr[i] === '/' && arr[i + 1] === '/') {
        while (i < arr.length && arr[i] !== '\n') i++;
        continue;
      }
      if (arr[i] === '{') {
        const end = findMatchingDelimiter(arr, i, '{', '}');
        if (end < 0) throw new Error(`Unbalanced branch object in map '${mapId}'`);
        let bSrc = arr.slice(i, end + 1);
        const lineStart = arr.lastIndexOf('\n', i) + 1;
        const objIndent = arr.slice(lineStart, i).match(/^\s*/)[0];
        const propIndent = `${objIndent}  `;
        if (dangers[idx] !== undefined) bSrc = setObjectProp(bSrc, 'danger', String(formatDanger(dangers[idx])), propIndent);
        if (bakes[idx]) bSrc = setObjectProp(bSrc, 'bake', formatRouteBake(bakes[idx], propIndent), propIndent);
        out.push(arr.slice(last, i), bSrc);
        last = end + 1;
        i = end + 1;
        idx++;
        continue;
      }
      i++;
    }
    out.push(arr.slice(last));
    arr = out.join('');
    objSrc = objSrc.slice(0, valStart) + arr + objSrc.slice(valEnd);
  }
  if (mainDanger !== undefined) objSrc = setObjectProp(objSrc, 'mainDanger', String(formatDanger(mainDanger)), '    ');

  let updatedSrc = src.slice(0, range.start) + objSrc + src.slice(range.end + 1);
  if (src.includes('\r\n')) updatedSrc = updatedSrc.replace(/\r?\n/g, '\r\n');
  if (updatedSrc === src) return { trackDataPath: TRACK_DATA_PATH, changed: false };
  validateEsmSyntax(updatedSrc);
  fs.writeFileSync(TRACK_DATA_PATH, updatedSrc, 'utf8');
  return { trackDataPath: TRACK_DATA_PATH, changed: true };
}

/**
 * Sync MAP_PAR_TIMES[mapId] in routes/api.js if present.
 */
export function syncRouteParTime(mapId, parTime) {
  if (!fs.existsSync(API_ROUTES_PATH)) return false;
  const src = fs.readFileSync(API_ROUTES_PATH, 'utf8');
  const escapedId = mapId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`(['"]${escapedId}['"]\\s*:\\s*)([0-9]+(?:\\.[0-9]+)?)`);
  if (!re.test(src)) return false;
  const updated = src.replace(re, `$1${parTime}`);
  if (updated === src) return false;
  const check = spawnSync(process.execPath, ['--check'], { input: updated, encoding: 'utf8' });
  if (check.status !== 0) {
    throw new Error(`routes/api.js syntax check failed after MAP_PAR_TIMES update:\n${check.stderr}`);
  }
  fs.writeFileSync(API_ROUTES_PATH, updated, 'utf8');
  return true;
}
