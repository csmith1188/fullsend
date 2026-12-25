// Standalone Local Balance Simulator Server for Full Send
// Run via: npm run balance-sim (default http://127.0.0.1:3003)

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import express from 'express';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const PUBLIC_SRC_DIR = path.join(ROOT, 'public', 'src');
const PUBLIC_DATA_DIR = path.join(ROOT, 'public', 'data');
const GAME_ASSETS_DIR = path.join(ROOT, 'public', 'assets');
const CUSTOM_MAPS_DIR = path.join(ROOT, 'custom-maps');
const SIM_PUBLIC_DIR = path.join(import.meta.dirname, 'public');
const TRACK_DATA_PATH = path.join(PUBLIC_SRC_DIR, 'track-data.js');

const PORT = Number(process.env.BALANCE_SIM_PORT) || 3003;
const HOST = process.env.BALANCE_SIM_HOST || '127.0.0.1';

const MAP_ID_RE = /^[a-z0-9][a-z0-9-_]{0,63}$/;

async function loadFreshTrackData() {
  const url = `${pathToFileURL(TRACK_DATA_PATH).href}?v=${Date.now()}-${Math.random().toString(36).slice(2)}`;
  return import(url);
}

// Dev maps (the Proving Ground) live outside MAPS on purpose; the balance sim lists them separately.
async function loadDevMaps() {
  const mod = await import(pathToFileURL(path.join(PUBLIC_SRC_DIR, 'dev-maps.js')).href);
  return mod.DEV_MAPS || [];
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
        parTime: data.parTime || 68,
      });
    } catch {
      // Skip malformed custom map folders
    }
  }
  results.sort((a, b) => a.id.localeCompare(b.id));
  return results;
}

const app = express();

// Prevent browser caching of shared simulation modules / CSV so live tuning reloads cleanly
app.use((req, res, next) => {
  if (req.path.startsWith('/shared/') || req.path.startsWith('/data/')) {
    res.setHeader('Cache-Control', 'no-store');
  }
  next();
});

// Static mounts mirroring tools/map-editor/server.mjs
app.use('/shared', express.static(PUBLIC_SRC_DIR));
app.use('/data', express.static(PUBLIC_DATA_DIR));
app.use('/game-assets', express.static(GAME_ASSETS_DIR));
app.use('/custom-assets', express.static(CUSTOM_MAPS_DIR));
app.use('/', express.static(SIM_PUBLIC_DIR));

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

// List all built-in game maps (grouped by Cup) + custom maps
app.get('/api/maps', async (req, res) => {
  try {
    const mod = await loadFreshTrackData();
    const hasDirtTrack = (m) => (m.branches || []).some((b) => b.surface === 'DIRT_TRACK' || ((b.terrainMix ?? 1) >= 0.4 && (b.terrainMix ?? 1) <= 0.6))
      || (m.controlPoints || []).some((p) => (p.terrainMix ?? 1) >= 0.4 && (p.terrainMix ?? 1) <= 0.6);
    const gameMaps = (mod.MAPS || []).map((m) => ({
      id: m.id,
      name: m.name,
      badge: m.badge || '',
      cup: m.cup || 'green-circle',
      size: m.size || 1024,
      laps: m.laps || 3,
      parTime: m.parTime || 68,
      hasDirtTrack: hasDirtTrack(m),
    }));
    const customMaps = listCustomMaps();
    const cups = (mod.CUPS || []).map((c) => ({
      id: c.id,
      name: c.name,
      shortName: c.shortName,
    }));
    const devMaps = (await loadDevMaps()).map((m) => ({
      id: m.id,
      name: m.name,
      size: m.size,
      laps: m.laps || 3,
      version: m.version,
    }));
    res.json({ gameMaps, customMaps, cups, devMaps });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Load a specific game or custom map definition + asset URLs
app.get('/api/maps/:source/:id', async (req, res) => {
  try {
    const { source, id } = req.params;
    const cacheBust = `?v=${Date.now()}`;

    if (source === 'game' || source === 'dev') {
      const mapDef = source === 'game'
        ? ((await loadFreshTrackData()).MAPS || []).find((m) => m.id === id)
        : (await loadDevMaps()).find((m) => m.id === id);
      if (!mapDef) return res.status(404).json({ error: `${source === 'dev' ? 'Dev' : 'Game'} map '${id}' not found` });
      const relPaths = getGameAssetRelPaths(mapDef);
      const layerUrls = {};
      const layerExists = {};
      for (const key of ['map', 'preview', 'surface', 'height', 'mud', 'scenery']) {
        const fsPath = assetRelToFsPath(relPaths[key]);
        layerExists[key] = fs.existsSync(fsPath);
        layerUrls[key] = layerExists[key] ? `${assetRelToUrl(relPaths[key])}${cacheBust}` : null;
      }
      return res.json({
        source,
        mapDef,
        layerUrls,
        layerExists,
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
      for (const key of ['map', 'preview', 'surface', 'height', 'mud', 'scenery']) {
        const fileName = `${id}-${key}.png`;
        const fsPath = path.join(dir, fileName);
        layerExists[key] = fs.existsSync(fsPath);
        layerUrls[key] = layerExists[key] ? `/custom-assets/${id}/${fileName}${cacheBust}` : null;
      }
      return res.json({
        source: 'custom',
        mapDef,
        layerUrls,
        layerExists,
      });
    }

    return res.status(400).json({ error: 'Invalid map source (must be game or custom)' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.listen(PORT, HOST, () => {
  console.log(`Full Send Balance Simulator running at http://${HOST}:${PORT}`);
});
