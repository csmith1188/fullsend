// Standalone Local Map Editor Server for Full Send
// Run via: npm run map-editor (default http://127.0.0.1:3002)

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import express from 'express';
import { PNG } from 'pngjs';
import { patchGameMapInTrackData, patchRouteBakesInTrackData } from './track-data-writer.mjs';
import { Track } from '../../public/src/track.js';
import { decodeTrackHeight } from '../../public/src/height-codec.js';
import { bakeTrackRoutes } from '../../public/src/route-bake.js';
import { normalizeStructureDef, isValidStructureTextureName } from '../../public/src/structures.js';
import { normalizeDummyCarDef } from '../../public/src/dummy-cars.js';
import { normalizeFlagPoleDef, isValidFlagImageName } from '../../public/src/flag-poles.js';
import { normalizeLightPostDef, isValidLightImageName } from '../../public/src/light-posts.js';
import { normalizeSoundEmitterDef, isValidSoundFileName } from '../../public/src/sound-emitters.js';
import { validateChunkDef, CHUNK_SIZE } from '../../public/src/map-chunks.js';
import { copyDoodadMeta, ensureMapDoodads, normalizeCameraDef, normalizeWeatherController } from '../../public/src/doodads.js';
import { normalizeTriggerGates } from '../../public/src/trigger-gates.js';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const PUBLIC_SRC_DIR = path.join(ROOT, 'public', 'src');
const PUBLIC_DATA_DIR = path.join(ROOT, 'public', 'data');
const GAME_ASSETS_DIR = path.join(ROOT, 'public', 'assets');
const CUSTOM_MAPS_DIR = path.join(ROOT, 'custom-maps');
const CUSTOM_CHUNKS_DIR = path.join(ROOT, 'custom-chunks');
const EDITOR_PUBLIC_DIR = path.join(import.meta.dirname, 'public');
const TRACK_DATA_PATH = path.join(PUBLIC_SRC_DIR, 'track-data.js');
const STRUCTURE_TEX_DIR = path.join(GAME_ASSETS_DIR, 'structures');
const FLAG_IMAGE_DIR = path.join(GAME_ASSETS_DIR, 'flags');
const LIGHT_IMAGE_DIR = path.join(GAME_ASSETS_DIR, 'lights');
const SOUND_DIR = path.join(GAME_ASSETS_DIR, 'sounds');
const MAX_SOUND_BYTES = 10 * 1024 * 1024;

const PORT = Number(process.env.MAP_EDITOR_PORT) || 3002;
const HOST = process.env.MAP_EDITOR_HOST || '127.0.0.1';

fs.mkdirSync(CUSTOM_MAPS_DIR, { recursive: true });
fs.mkdirSync(CUSTOM_CHUNKS_DIR, { recursive: true });
fs.mkdirSync(STRUCTURE_TEX_DIR, { recursive: true });
fs.mkdirSync(FLAG_IMAGE_DIR, { recursive: true });
fs.mkdirSync(LIGHT_IMAGE_DIR, { recursive: true });
fs.mkdirSync(SOUND_DIR, { recursive: true });

const MAP_ID_RE = /^[a-z0-9][a-z0-9-_]{0,63}$/;

async function loadFreshTrackData() {
  const url = `${pathToFileURL(TRACK_DATA_PATH).href}?v=${Date.now()}-${Math.random().toString(36).slice(2)}`;
  return import(url);
}

function getGameAssetRelPaths(mapDef) {
  const assets = mapDef.assets || {};
  const id = mapDef.id;
  const isLegacy = id === 'canyon-rally';
  return {
    map: assets.map || (isLegacy ? 'assets/track-map.png' : `assets/maps/${id}-map.png`),
    preview: assets.preview || (isLegacy ? 'assets/track-preview.png' : `assets/maps/${id}-preview.png`),
    surface: assets.surface || (isLegacy ? 'assets/track-surface.png' : `assets/maps/${id}-surface.png`),
    height: assets.height || (isLegacy ? 'assets/track-height.png' : `assets/maps/${id}-height.png`),
    mud: assets.mud || (isLegacy ? 'assets/track-mud.png' : `assets/maps/${id}-mud.png`),
    scenery: assets.scenery || (isLegacy ? 'assets/track-scenery.png' : `assets/maps/${id}-scenery.png`),
  };
}

function assetRelToFsPath(relPath) {
  const stripped = String(relPath || '').replace(/^assets[\\/]/, '');
  return path.join(GAME_ASSETS_DIR, stripped);
}

function assetRelToUrl(relPath) {
  const stripped = String(relPath || '').replace(/^assets[\\/]/, '');
  return `/game-assets/${stripped.replace(/\\/g, '/')}`;
}

function decodeBase64Png(dataUrlOrBase64) {
  if (typeof dataUrlOrBase64 !== 'string' || !dataUrlOrBase64.length) return null;
  const cleaned = dataUrlOrBase64.replace(/^data:image\/png;base64,/, '');
  const buf = Buffer.from(cleaned, 'base64');
  // Verify PNG signature
  if (buf.length < 8 || buf[0] !== 137 || buf[1] !== 80 || buf[2] !== 78 || buf[3] !== 71) {
    throw new Error('Invalid PNG payload');
  }
  return buf;
}

function serializePoint(p) {
  const out = { x: p.x, y: p.y };
  if (p.halfWidth !== undefined && p.halfWidth !== null && Number.isFinite(Number(p.halfWidth))) {
    out.halfWidth = Number(p.halfWidth);
  }
  if (p.wallOffset !== undefined && p.wallOffset !== null && Number.isFinite(Number(p.wallOffset))) {
    out.wallOffset = Number(p.wallOffset);
  }
  if (p.terrainMix !== undefined && p.terrainMix !== null && Number.isFinite(Number(p.terrainMix))) {
    out.terrainMix = Math.max(0, Math.min(1, Number(p.terrainMix)));
  }
  // Editor-only: per-point Bank for road grading (the game reads only the height PNG).
  if (Number(p.bank) > 0) {
    out.bank = Math.min(16, Number(p.bank));
  }
  return out;
}

// Editor-only road grading settings (see public/road-grade.js; kept in step with serializeGrade).
const GRADE_STRENGTH_DEFAULT = 0.5;
function serializeGradeField(g) {
  if (!g || typeof g !== 'object') return null;
  const clampN = (v, lo, hi, d) => (Number.isFinite(Number(v)) ? Math.max(lo, Math.min(hi, Number(v))) : d);
  const out = {};
  if (g.smooth) out.smooth = true;
  const strength = clampN(g.smoothStrength, 0, 1, GRADE_STRENGTH_DEFAULT);
  if (strength !== GRADE_STRENGTH_DEFAULT) out.smoothStrength = Math.round(strength * 100) / 100;
  if (g.bank) out.bank = true;
  const cut = clampN(g.cutDepth, 0, 20, 0);
  if (cut > 0) out.cutDepth = Math.round(cut * 10) / 10;
  const taper = clampN(g.cutTaper, 0, 160, 0);
  if (taper > 0) out.cutTaper = Math.round(taper);
  return Object.keys(out).length ? out : null;
}
// What the last grading stamp of a spline used (re-stamp warning after a reload).
function serializeStampedField(st) {
  if (!st || typeof st !== 'object') return null;
  return {
    cutDepth: Math.max(0, Math.min(20, Number(st.cutDepth) || 0)),
    smooth: Boolean(st.smooth),
    smoothStrength: Math.max(0, Math.min(1, Number(st.smoothStrength) || 0)),
  };
}
function gradeProps(obj) {
  const out = {};
  const g = serializeGradeField(obj && obj.grade);
  if (g) out.grade = g;
  const st = serializeStampedField(obj && obj.stamped);
  if (st) out.stamped = st;
  return out;
}

function serializeStructures(list) {
  if (!Array.isArray(list)) return [];
  return list.map((s) => {
    const n = normalizeStructureDef(s);
    const r1 = (v) => Math.round(v * 10) / 10;
    const walls = Object.keys(n.walls).length ? { walls: n.walls } : {};
    const foundation = n.foundationHeight > 0
      ? { foundationHeight: r1(n.foundationHeight), foundationTexture: n.foundationTexture }
      : {};
    return copyDoodadMeta(s, {
      x: r1(n.x),
      y: r1(n.y),
      width: r1(n.width),
      depth: r1(n.depth),
      angle: n.angle,
      height: r1(n.height),
      peakHeight: r1(n.peakHeight),
      ridgePos: Math.round(n.ridgePos * 1000) / 1000,
      wallTexture: n.wallTexture,
      roofTexture: n.roofTexture,
      ...walls,
      texScale: r1(n.texScale),
      ...foundation,
    }, 'structure');
  });
}

function serializeDummyCars(list) {
  if (!Array.isArray(list)) return [];
  return list.map((d) => copyDoodadMeta(d, normalizeDummyCarDef(d), 'dummyCar'));
}

function serializeFlagPoles(list) {
  if (!Array.isArray(list)) return [];
  return list.map((d) => copyDoodadMeta(d, normalizeFlagPoleDef(d), 'flagPole'));
}

function serializeLightPosts(list) {
  if (!Array.isArray(list)) return [];
  return list.map((d) => copyDoodadMeta(d, normalizeLightPostDef(d), 'lightPost'));
}

function serializeSoundEmitters(list) {
  if (!Array.isArray(list)) return [];
  return list.map((d) => copyDoodadMeta(d, normalizeSoundEmitterDef(d), 'soundEmitter'));
}

// Route danger 0..1 (the AI's risk slider for a spline), two decimals.
function serializeDanger(v) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.round(Math.max(0, Math.min(1, n)) * 100) / 100 : 0;
}

/**
 * Bake the AI route costs of a saved map from its PNG files on disk (see public/src/route-bake.js).
 * Returns one bake per branch, or null when the surface/height layers are missing.
 */
function bakeRoutesFromFiles(mapDef, pngPaths) {
  if (!Array.isArray(mapDef.branches) || mapDef.branches.length === 0) return [];
  const readPng = (p) => (p && fs.existsSync(p) ? PNG.sync.read(fs.readFileSync(p)) : null);
  const surfacePng = readPng(pngPaths.surface);
  const heightPng = readPng(pngPaths.height);
  if (!surfacePng || !heightPng) return null;
  const sceneryPng = readPng(pngPaths.scenery);
  const track = new Track(
    { width: surfacePng.width, height: surfacePng.height, data: surfacePng.data },
    decodeTrackHeight(heightPng, mapDef),
    mapDef,
    null,
    sceneryPng ? { width: sceneryPng.width, height: sceneryPng.height, data: sceneryPng.data } : null,
  );
  return bakeTrackRoutes(track);
}

function stripBakes(mapDef) {
  if (!Array.isArray(mapDef.branches)) return mapDef;
  return {
    ...mapDef,
    branches: mapDef.branches.map((b) => {
      const { bake, ...rest } = b || {};
      return rest;
    }),
  };
}

function serializeEditableMapDef(mapDef) {
  ensureMapDoodads(mapDef);
  return {
    id: mapDef.id,
    cup: mapDef.cup || 'green-circle',
    name: mapDef.name || mapDef.id.toUpperCase(),
    badge: mapDef.badge || '',
    subtitle: mapDef.subtitle || '',
    size: mapDef.size || 1024,
    laps: mapDef.laps || 3,
    parTime: mapDef.parTime || 68,
    maxHeight: mapDef.maxHeight || 44,
    ...(mapDef.heightEncoding === 'rg16' ? { heightEncoding: 'rg16' } : {}),
    trackHalfWidth: mapDef.trackHalfWidth || 46,
    wallOffset: mapDef.wallOffset || 76,
    ...(Number.isFinite(Number(mapDef.wallHeight)) && Math.abs(Number(mapDef.wallHeight) - 7.5) > 1e-6
      ? { wallHeight: Math.round(Math.max(0, Math.min(40, Number(mapDef.wallHeight))) * 10) / 10 }
      : {}),
    ...(serializeDanger(mapDef.mainDanger) > 0 ? { mainDanger: serializeDanger(mapDef.mainDanger) } : {}),
    ...gradeProps(mapDef),
    controlPoints: Array.isArray(mapDef.controlPoints)
      ? mapDef.controlPoints.map(serializePoint)
      : [],
    branches: Array.isArray(mapDef.branches)
      ? mapDef.branches.map((b) => {
          const terrainMix = Number.isFinite(Number(b.terrainMix))
            ? Math.max(0, Math.min(1, Number(b.terrainMix)))
            : (b.rocky ? 0.9 : (b.surface === 'PAVEMENT' ? 0.0 : (b.surface === 'DIRT_TRACK' ? 0.35 : 0.65)));
          return {
            surface: b.surface || (terrainMix < 0.25 ? 'PAVEMENT' : (terrainMix <= 0.75 ? 'DIRT_TRACK' : 'DIRT')),
            terrainMix,
            halfWidth: b.halfWidth ?? 26,
            wallOffset: b.wallOffset ?? 44,
            rocky: terrainMix >= 0.75 || Boolean(b.rocky),
            windingLow: Boolean(b.windingLow),
            crestHeight: b.crestHeight || 0,
            ...(serializeDanger(b.danger) > 0 ? { danger: serializeDanger(b.danger) } : {}),
            ...gradeProps(b),
            points: Array.isArray(b.points) ? b.points.map(serializePoint) : [],
          };
        })
      : [],
    pitStrips: Array.isArray(mapDef.pitStrips)
      ? mapDef.pitStrips.map((p) => {
          const out = {
            tStart: p.tStart,
            tEnd: p.tEnd,
            lateral: p.lateral,
            halfWid: p.halfWid ?? 9,
          };
          if (Number.isInteger(p.branchIdx) && p.branchIdx >= 0) {
            out.branchIdx = p.branchIdx;
          }
          return out;
        })
      : [],
    structures: serializeStructures(mapDef.structures),
    dummyCars: serializeDummyCars(mapDef.dummyCars),
    flagPoles: serializeFlagPoles(mapDef.flagPoles),
    lightPosts: serializeLightPosts(mapDef.lightPosts),
    soundEmitters: serializeSoundEmitters(mapDef.soundEmitters),
    poiZones: mapDef.poiZones, // normalized by ensureMapDoodads above
    cameras: (mapDef.cameras || []).map((c, i) => normalizeCameraDef(c, `camera-${i + 1}`)),
    triggerGates: normalizeTriggerGates(mapDef.triggerGates),
    weatherController: normalizeWeatherController(mapDef.weatherController),
  };
}

function listCustomMaps() {
  if (!fs.existsSync(CUSTOM_MAPS_DIR)) return [];
  const entries = fs.readdirSync(CUSTOM_MAPS_DIR, { withFileTypes: true });
  const results = [];
  for (const ent of entries) {
    if (!ent.isDirectory()) continue;
    const id = ent.name;
    if (!MAP_ID_RE.test(id)) continue;
    const jsonPath = path.join(CUSTOM_MAPS_DIR, id, 'track-data.json');
    if (!fs.existsSync(jsonPath)) continue;
    try {
      const data = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
      results.push({
        id,
        name: data.name || id.toUpperCase(),
        cup: data.cup || 'custom',
        size: data.size || 1024,
        laps: data.laps || 3,
      });
    } catch {
      // Skip malformed custom map folders
    }
  }
  results.sort((a, b) => a.id.localeCompare(b.id));
  return results;
}

const app = express();
app.use(express.json({ limit: '160mb' }));

// Static mounts
app.use('/shared', express.static(PUBLIC_SRC_DIR));
app.use('/data', express.static(PUBLIC_DATA_DIR));
app.use('/game-assets', express.static(GAME_ASSETS_DIR));
app.use('/custom-assets', express.static(CUSTOM_MAPS_DIR));
app.use('/custom-chunks', express.static(CUSTOM_CHUNKS_DIR));
app.use('/', express.static(EDITOR_PUBLIC_DIR));

// Required by /shared/assets.js -> parts-data.js (pulled in by viewport-3d.js)
app.get('/parts-manifest.json', async (req, res) => {
  try {
    const partsRoot = path.join(PUBLIC_SRC_DIR, 'parts');
    const files = [];
    async function walk(dir) {
      const entries = await fs.promises.readdir(dir, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.name.startsWith('.') || entry.name.startsWith('_')) continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          await walk(full);
        } else if (entry.isFile() && entry.name.endsWith('.js')) {
          files.push(path.relative(PUBLIC_SRC_DIR, full).split(path.sep).join('/'));
        }
      }
    }
    await walk(partsRoot);
    files.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    res.setHeader('Cache-Control', 'no-store');
    res.json({ files });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// List all game maps + custom maps
app.get('/api/maps', async (req, res) => {
  try {
    const mod = await loadFreshTrackData();
    const gameMaps = (mod.MAPS || []).map((m) => ({
      id: m.id,
      name: m.name,
      cup: m.cup || 'green-circle',
      size: m.size || 1024,
      laps: m.laps || 3,
    }));
    const customMaps = listCustomMaps();
    const cups = (mod.CUPS || []).map((c) => ({ id: c.id, name: c.name, shortName: c.shortName }));
    res.json({ gameMaps, customMaps, cups });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Load a specific game or custom map
app.get('/api/maps/:source/:id', async (req, res) => {
  try {
    const { source, id } = req.params;
    const cacheBust = `?v=${Date.now()}`;

    if (source === 'game') {
      const mod = await loadFreshTrackData();
      const mapDef = (mod.MAPS || []).find((m) => m.id === id);
      if (!mapDef) return res.status(404).json({ error: `Game map '${id}' not found` });
      const relPaths = getGameAssetRelPaths(mapDef);
      const layerUrls = {};
      const layerExists = {};
      for (const key of ['map', 'surface', 'height', 'mud', 'scenery']) {
        const fsPath = assetRelToFsPath(relPaths[key]);
        layerExists[key] = fs.existsSync(fsPath);
        layerUrls[key] = layerExists[key] ? `${assetRelToUrl(relPaths[key])}${cacheBust}` : null;
      }
      return res.json({
        source: 'game',
        mapDef: serializeEditableMapDef(mapDef),
        layerUrls,
        layerExists,
        fileTargets: {
          trackData: 'public/src/track-data.js',
          ...Object.fromEntries(
            Object.entries(relPaths).map(([k, rel]) => [k, `public/${rel}`])
          ),
        },
      });
    }

    if (source === 'custom') {
      if (!MAP_ID_RE.test(id)) return res.status(400).json({ error: 'Invalid custom map ID' });
      const dir = path.join(CUSTOM_MAPS_DIR, id);
      const jsonPath = path.join(dir, 'track-data.json');
      if (!fs.existsSync(jsonPath)) {
        return res.status(404).json({ error: `Custom map '${id}' not found` });
      }
      const mapDef = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
      const layerUrls = {};
      const layerExists = {};
      for (const key of ['map', 'surface', 'height', 'mud', 'scenery']) {
        const fileName = `${id}-${key}.png`;
        const fsPath = path.join(dir, fileName);
        layerExists[key] = fs.existsSync(fsPath);
        layerUrls[key] = layerExists[key] ? `/custom-assets/${id}/${fileName}${cacheBust}` : null;
      }
      return res.json({
        source: 'custom',
        mapDef: serializeEditableMapDef(mapDef),
        layerUrls,
        layerExists,
        fileTargets: {
          trackData: `custom-maps/${id}/track-data.json`,
          map: `custom-maps/${id}/${id}-map.png`,
          preview: `custom-maps/${id}/${id}-preview.png`,
          surface: `custom-maps/${id}/${id}-surface.png`,
          height: `custom-maps/${id}/${id}-height.png`,
          mud: `custom-maps/${id}/${id}-mud.png`,
          scenery: `custom-maps/${id}/${id}-scenery.png`,
        },
      });
    }

    return res.status(400).json({ error: 'Invalid map source (must be game or custom)' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Overwrite a built-in game map (5 PNGs + public/src/track-data.js)
app.post('/api/maps/game/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const { mapDef, layers } = req.body || {};
    if (!mapDef || !layers) {
      return res.status(400).json({ error: 'Missing mapDef or layers in request body' });
    }

    const mod = await loadFreshTrackData();
    const existing = (mod.MAPS || []).find((m) => m.id === id);
    if (!existing) {
      return res.status(404).json({ error: `Game map '${id}' not found in track-data.js` });
    }

    // Validate & decode PNG buffers first so we fail before partial writes
    const relPaths = getGameAssetRelPaths(existing);
    const decodedBuffers = {};
    for (const key of ['map', 'preview', 'surface', 'height', 'mud', 'scenery']) {
      if (layers[key]) {
        decodedBuffers[key] = decodeBase64Png(layers[key]);
      }
    }

    // Patch track-data.js (validates ESM syntax before writing)
    const patchResult = patchGameMapInTrackData(id, stripBakes(mapDef));

    // Write PNG layers
    const writtenFiles = ['public/src/track-data.js'];
    for (const [key, buf] of Object.entries(decodedBuffers)) {
      const targetFs = assetRelToFsPath(relPaths[key]);
      fs.mkdirSync(path.dirname(targetFs), { recursive: true });
      fs.writeFileSync(targetFs, buf);
      writtenFiles.push(`public/${relPaths[key]}`);
    }

    // Bake the AI route costs from what was just written, so the stored bake matches the game's Track.
    let routesBaked = 0;
    let routeBakeError = null;
    try {
      const saved = ((await loadFreshTrackData()).MAPS || []).find((m) => m.id === id);
      const bakes = saved ? bakeRoutesFromFiles(saved, {
        surface: assetRelToFsPath(relPaths.surface),
        height: assetRelToFsPath(relPaths.height),
        scenery: assetRelToFsPath(relPaths.scenery),
      }) : null;
      if (bakes === null) routeBakeError = 'surface/height layers missing';
      else if (bakes.length > 0) {
        patchRouteBakesInTrackData(id, { bakes });
        routesBaked = bakes.length;
      }
    } catch (bakeErr) {
      routeBakeError = bakeErr.message;
    }

    res.json({
      ok: true,
      source: 'game',
      id,
      writtenFiles,
      parTimeSynced: patchResult.parTimeSynced,
      routesBaked,
      routeBakeError,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Create or overwrite a custom map in custom-maps/<id>/
app.post('/api/maps/custom/:id', (req, res) => {
  try {
    const { id } = req.params;
    if (!MAP_ID_RE.test(id)) {
      return res.status(400).json({
        error: 'Custom map ID must be lowercase alphanumeric with hyphens/underscores (1-64 chars)',
      });
    }
    const { mapDef, layers } = req.body || {};
    if (!mapDef || !layers) {
      return res.status(400).json({ error: 'Missing mapDef or layers in request body' });
    }

    const decodedBuffers = {};
    for (const key of ['map', 'preview', 'surface', 'height', 'mud', 'scenery']) {
      if (layers[key]) {
        decodedBuffers[key] = decodeBase64Png(layers[key]);
      }
    }

    const dir = path.join(CUSTOM_MAPS_DIR, id);
    fs.mkdirSync(dir, { recursive: true });

    const serialized = serializeEditableMapDef({ ...mapDef, id });
    serialized.assets = {
      map: `${id}-map.png`,
      preview: `${id}-preview.png`,
      surface: `${id}-surface.png`,
      height: `${id}-height.png`,
      mud: `${id}-mud.png`,
      scenery: `${id}-scenery.png`,
    };
    const jsonPath = path.join(dir, 'track-data.json');
    fs.writeFileSync(jsonPath, `${JSON.stringify(serialized, null, 2)}\n`, 'utf8');

    const writtenFiles = [`custom-maps/${id}/track-data.json`];
    for (const [key, buf] of Object.entries(decodedBuffers)) {
      const fileName = `${id}-${key}.png`;
      fs.writeFileSync(path.join(dir, fileName), buf);
      writtenFiles.push(`custom-maps/${id}/${fileName}`);
    }

    let routesBaked = 0;
    let routeBakeError = null;
    try {
      const bakes = bakeRoutesFromFiles(serialized, {
        surface: path.join(dir, `${id}-surface.png`),
        height: path.join(dir, `${id}-height.png`),
        scenery: path.join(dir, `${id}-scenery.png`),
      });
      if (bakes === null) routeBakeError = 'surface/height layers missing';
      else if (bakes.length > 0) {
        bakes.forEach((bake, i) => { serialized.branches[i].bake = bake; });
        fs.writeFileSync(jsonPath, `${JSON.stringify(serialized, null, 2)}\n`, 'utf8');
        routesBaked = bakes.length;
      }
    } catch (bakeErr) {
      routeBakeError = bakeErr.message;
    }

    res.json({
      ok: true,
      source: 'custom',
      id,
      writtenFiles,
      routesBaked,
      routeBakeError,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Structure texture library (public/assets/structures/), shared by all maps
app.get('/api/structure-textures', (req, res) => {
  try {
    const files = fs.readdirSync(STRUCTURE_TEX_DIR, { withFileTypes: true })
      .filter((e) => e.isFile() && isValidStructureTextureName(e.name))
      .map((e) => e.name)
      .sort((a, b) => a.localeCompare(b));
    res.setHeader('Cache-Control', 'no-store');
    res.json({ files, folder: 'public/assets/structures' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Upload a texture image (browser re-encodes to PNG). Body: { name, data: dataURL/base64 PNG, overwrite }
app.post('/api/structure-textures', (req, res) => {
  try {
    const { name, data, overwrite } = req.body || {};
    const base = String(name || '')
      .replace(/\.[A-Za-z0-9]+$/, '')
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60);
    if (!base) return res.status(400).json({ error: 'Invalid texture name' });
    const fileName = `${base}.png`;
    if (!isValidStructureTextureName(fileName)) {
      return res.status(400).json({ error: 'Invalid texture name' });
    }
    const buf = decodeBase64Png(data);
    if (!buf) return res.status(400).json({ error: 'Missing PNG data' });
    const target = path.join(STRUCTURE_TEX_DIR, fileName);
    if (fs.existsSync(target) && !overwrite) {
      return res.status(409).json({ error: `Texture '${fileName}' already exists`, fileName });
    }
    fs.writeFileSync(target, buf);
    res.json({ ok: true, fileName, path: `public/assets/structures/${fileName}` });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Flag image library (public/assets/flags/), shared by all maps
app.get('/api/flag-images', (req, res) => {
  try {
    const files = fs.readdirSync(FLAG_IMAGE_DIR, { withFileTypes: true })
      .filter((e) => e.isFile() && isValidFlagImageName(e.name))
      .map((e) => e.name)
      .sort((a, b) => a.localeCompare(b));
    res.setHeader('Cache-Control', 'no-store');
    res.json({ files, folder: 'public/assets/flags' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Upload a flag image (browser re-encodes to PNG). Body: { name, data: dataURL/base64 PNG, overwrite }
app.post('/api/flag-images', (req, res) => {
  try {
    const { name, data, overwrite } = req.body || {};
    const base = String(name || '')
      .replace(/\.[A-Za-z0-9]+$/, '')
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60);
    const fileName = `${base}.png`;
    if (!base || !isValidFlagImageName(fileName)) {
      return res.status(400).json({ error: 'Invalid image name' });
    }
    const buf = decodeBase64Png(data);
    if (!buf) return res.status(400).json({ error: 'Missing PNG data' });
    const target = path.join(FLAG_IMAGE_DIR, fileName);
    if (fs.existsSync(target) && !overwrite) {
      return res.status(409).json({ error: `Flag image '${fileName}' already exists`, fileName });
    }
    fs.writeFileSync(target, buf);
    res.json({ ok: true, fileName, path: `public/assets/flags/${fileName}` });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Lamp head image library (public/assets/lights/), shared by all maps
app.get('/api/light-images', (req, res) => {
  try {
    const files = fs.readdirSync(LIGHT_IMAGE_DIR, { withFileTypes: true })
      .filter((e) => e.isFile() && isValidLightImageName(e.name))
      .map((e) => e.name)
      .sort((a, b) => a.localeCompare(b));
    res.setHeader('Cache-Control', 'no-store');
    res.json({ files, folder: 'public/assets/lights' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Upload a lamp head image (browser re-encodes to PNG). Body: { name, data: dataURL/base64 PNG, overwrite }
app.post('/api/light-images', (req, res) => {
  try {
    const { name, data, overwrite } = req.body || {};
    const base = String(name || '')
      .replace(/\.[A-Za-z0-9]+$/, '')
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60);
    const fileName = `${base}.png`;
    if (!base || !isValidLightImageName(fileName)) {
      return res.status(400).json({ error: 'Invalid image name' });
    }
    const buf = decodeBase64Png(data);
    if (!buf) return res.status(400).json({ error: 'Missing PNG data' });
    const target = path.join(LIGHT_IMAGE_DIR, fileName);
    if (fs.existsSync(target) && !overwrite) {
      return res.status(409).json({ error: `Lamp image '${fileName}' already exists`, fileName });
    }
    fs.writeFileSync(target, buf);
    res.json({ ok: true, fileName, path: `public/assets/lights/${fileName}` });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Sound emitter library (public/assets/sounds/), shared by all maps
app.get('/api/sounds', (req, res) => {
  try {
    const files = fs.readdirSync(SOUND_DIR, { withFileTypes: true })
      .filter((e) => e.isFile() && isValidSoundFileName(e.name))
      .map((e) => e.name)
      .sort((a, b) => a.localeCompare(b));
    res.setHeader('Cache-Control', 'no-store');
    res.json({ files, folder: 'public/assets/sounds' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

function soundFormatOf(buf) {
  if (buf.length >= 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WAVE') return 'wav';
  if (buf.length >= 4 && buf.toString('ascii', 0, 4) === 'OggS') return 'ogg';
  if (buf.length >= 3 && (buf.toString('ascii', 0, 3) === 'ID3' || (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0))) return 'mp3';
  return null;
}

// Upload a sound file as-is (WAV / MP3 / OGG). Body: { name, data: dataURL/base64, overwrite }
app.post('/api/sounds', (req, res) => {
  try {
    const { name, data, overwrite } = req.body || {};
    const base = String(name || '')
      .replace(/\.[A-Za-z0-9]+$/, '')
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60);
    if (typeof data !== 'string' || !data.length) return res.status(400).json({ error: 'Missing sound data' });
    const buf = Buffer.from(data.replace(/^data:[^,]*,/, ''), 'base64');
    if (buf.length > MAX_SOUND_BYTES) return res.status(400).json({ error: 'Sound files are limited to 10 MB' });
    const ext = soundFormatOf(buf);
    if (!ext) return res.status(400).json({ error: 'Not a WAV, MP3 or OGG file' });
    const fileName = `${base}.${ext}`;
    if (!base || !isValidSoundFileName(fileName)) {
      return res.status(400).json({ error: 'Invalid sound name' });
    }
    const target = path.join(SOUND_DIR, fileName);
    if (fs.existsSync(target) && !overwrite) {
      return res.status(409).json({ error: `Sound '${fileName}' already exists`, fileName });
    }
    fs.writeFileSync(target, buf);
    res.json({ ok: true, fileName, path: `public/assets/sounds/${fileName}` });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

function listCustomChunks() {
  if (!fs.existsSync(CUSTOM_CHUNKS_DIR)) return [];
  return fs.readdirSync(CUSTOM_CHUNKS_DIR, { withFileTypes: true })
    .filter((e) => e.isDirectory() && MAP_ID_RE.test(e.name))
    .map((e) => {
      const jsonPath = path.join(CUSTOM_CHUNKS_DIR, e.name, 'chunk.json');
      if (!fs.existsSync(jsonPath)) return null;
      try {
        const def = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
        return { id: e.name, type: def.type, name: def.name || e.name, size: def.size || CHUNK_SIZE };
      } catch {
        return { id: e.name, type: 'straight', name: e.name, size: CHUNK_SIZE };
      }
    })
    .filter(Boolean);
}

app.get('/api/chunks', (req, res) => {
  res.json({ chunks: listCustomChunks() });
});

app.get('/api/chunks/:id', (req, res) => {
  try {
    const { id } = req.params;
    if (!MAP_ID_RE.test(id)) return res.status(400).json({ error: 'Invalid chunk id' });
    const dir = path.join(CUSTOM_CHUNKS_DIR, id);
    const jsonPath = path.join(dir, 'chunk.json');
    if (!fs.existsSync(jsonPath)) return res.status(404).json({ error: `Chunk '${id}' not found` });
    const chunkDef = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
    const cacheBust = `?v=${Date.now()}`;
    const layerUrls = {};
    for (const key of ['map', 'preview', 'surface', 'height', 'mud', 'scenery']) {
      const fileName = `${id}-${key}.png`;
      layerUrls[key] = fs.existsSync(path.join(dir, fileName)) ? `/custom-chunks/${id}/${fileName}${cacheBust}` : null;
    }
    res.json({ id, chunkDef, layerUrls });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/chunks/:id', (req, res) => {
  try {
    const { id } = req.params;
    if (!MAP_ID_RE.test(id)) return res.status(400).json({ error: 'Invalid chunk id' });
    const { chunkDef, layers } = req.body || {};
    if (!chunkDef || !layers) return res.status(400).json({ error: 'Missing chunkDef or layers' });
    const def = { ...chunkDef, id, size: CHUNK_SIZE };
    const problems = validateChunkDef(def);
    if (problems.length) return res.status(400).json({ error: problems.join('; '), problems });
    const dir = path.join(CUSTOM_CHUNKS_DIR, id);
    fs.mkdirSync(dir, { recursive: true });
    def.assets = {
      map: `${id}-map.png`,
      preview: `${id}-preview.png`,
      surface: `${id}-surface.png`,
      height: `${id}-height.png`,
      mud: `${id}-mud.png`,
      scenery: `${id}-scenery.png`,
    };
    fs.writeFileSync(path.join(dir, 'chunk.json'), `${JSON.stringify(def, null, 2)}\n`, 'utf8');
    for (const key of ['map', 'preview', 'surface', 'height', 'mud', 'scenery']) {
      if (!layers[key]) continue;
      fs.writeFileSync(path.join(dir, `${id}-${key}.png`), decodeBase64Png(layers[key]));
    }
    res.json({ ok: true, id, problems: [] });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.listen(PORT, HOST, () => {
  console.log(`Full Send Map Editor running at http://${HOST}:${PORT}`);
  console.log(`Custom maps folder: ${CUSTOM_MAPS_DIR}`);
  console.log(`Custom chunks folder: ${CUSTOM_CHUNKS_DIR}`);
});
