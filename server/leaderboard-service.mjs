// Shared Leaderboard & Top-5 Server Disk Replay Storage
// Used by Time Trials, Contests, Tournament Rounds, Public Online, and GET /api/leaderboards.

import fs from 'node:fs/promises';
import path from 'node:path';
import { MAPS } from '../public/src/track-data.js';
import { SIM_PROTOCOL_VERSION, simCompatHash } from '../public/src/race-sim.js';

export const LEADERBOARD_LIMIT = 5;
/**
 * Boards show only times set under the current physics. Rows from older physics keep
 * their version and stay in the table (archived, never deleted); rivals are seeded per
 * version. Rows without a version predate physics v5 and default to 4.
 */
export const LEADERBOARD_PHYSICS_VERSION = SIM_PROTOCOL_VERSION;
export const LEGACY_PHYSICS_VERSION = 4;
export const TOP_REPLAYS_LIMIT = 5;
/** Single shared board per map — alternate weather scoreboards removed. */
export const LEADERBOARD_WEATHERS = ['clear'];

export const WEATHER_PAR_MULT = {
  clear: 1.0,
};

export const MAP_PAR_TIMES = {
  'canyon-rally': 69,
  'shortcut-circuit': 63,
  'baja-bypass': 48,
  'switchback-gorge': 110,
  'velocity-flats': 67,
  'endurance-ring': 176,
  'razor-shortcuts': 98,
  'diablo-bypass': 71,
  'serpent-gorge': 178,
  'velocity-ridge': 179,
  'hourglass-pass': 143,
  'titan-endurance': 277,
  'obsidian-basin': 232,
  'dagger-cut': 169,
  'cinder-bypass': 189,
  'fang-switchbacks': 308,
  'mach-canyon': 234,
  'abyss-marathon': 403,
};

export function getReplaysBaseDir() {
  return process.env.FULLSEND_REPLAYS_DIR
    ? path.resolve(process.env.FULLSEND_REPLAYS_DIR)
    : path.resolve(process.cwd(), 'data', 'replays');
}

export function normalizeLeaderboardWeather(_weather, _isWet = false) {
  return 'clear';
}

function sanitizeSegment(val) {
  return String(val || 'unknown').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64) || 'unknown';
}

export async function ensureLeaderboardSchema(db) {
  if (!db || typeof db.all !== 'function' || typeof db.run !== 'function') return;
  const cols = await db.all('PRAGMA table_info(leaderboard_entries)');
  const names = new Set(cols.map((c) => c.name));
  if (!names.has('is_wet')) {
    await db.run('ALTER TABLE leaderboard_entries ADD COLUMN is_wet INTEGER NOT NULL DEFAULT 0');
  }
  if (!names.has('weather')) {
    await db.run("ALTER TABLE leaderboard_entries ADD COLUMN weather TEXT NOT NULL DEFAULT 'clear'");
    await db.run(
      "UPDATE leaderboard_entries SET weather = 'rain' WHERE is_wet = 1 AND (weather IS NULL OR weather = '' OR weather = 'clear')"
    );
  }
  if (!names.has('replay_path')) {
    await db.run('ALTER TABLE leaderboard_entries ADD COLUMN replay_path TEXT');
  }
  if (!names.has('physics_version')) {
    await db.run(`ALTER TABLE leaderboard_entries ADD COLUMN physics_version INTEGER NOT NULL DEFAULT ${LEGACY_PHYSICS_VERSION}`);
  }
  await db.run(
    'CREATE INDEX IF NOT EXISTS idx_leaderboard_map_weather_time ON leaderboard_entries(map_id, weather, total_time ASC)'
  );
  await db.run(
    'CREATE INDEX IF NOT EXISTS idx_leaderboard_map_weather_version_time ON leaderboard_entries(map_id, weather, physics_version, total_time ASC)'
  );
}

export async function ensureMapRivalsSeeded(db, mapId, weather = 'clear') {
  if (!db || !mapId) return;
  const w = normalizeLeaderboardWeather(weather);
  const existing = await db.get(
    'SELECT id FROM leaderboard_entries WHERE map_id = ? AND weather = ? AND physics_version = ? AND is_rival = 1 LIMIT 1',
    [mapId, w, LEADERBOARD_PHYSICS_VERSION]
  );
  if (existing) return;

  const basePar = MAP_PAR_TIMES[mapId] || 68;
  const par = basePar * (WEATHER_PAR_MULT[w] || 1.0);
  const wetFlag = w === 'rain' ? 1 : 0;
  const rivals = [
    { name: 'APEX GHOST', build: 'PRO SPEC', time: par * 0.94 },
    { name: 'RALLY ACE', build: 'BAJA PRO', time: par * 1.00 },
    { name: 'CANYON KING', build: 'TRAIL RIG', time: par * 1.07 },
    { name: 'DRIFT WOLF', build: 'STREET 4X4', time: par * 1.15 },
    { name: 'ROOKIE SUV', build: 'STOCK 4X4', time: par * 1.24 },
  ];

  for (const r of rivals) {
    await db.run(
      `INSERT INTO leaderboard_entries (map_id, user_id, player_name, build_name, total_time, best_lap, is_rival, is_wet, weather, replay_path, physics_version)
       VALUES (?, NULL, ?, ?, ?, ?, 1, ?, ?, NULL, ?)`,
      [mapId, r.name, r.build, r.time, r.time / 3, wetFlag, w, LEADERBOARD_PHYSICS_VERSION]
    );
  }
}

export function formatLeaderboardRow(row, currentUserId) {
  return {
    id: row.id,
    name: row.player_name,
    build: row.build_name,
    time: Number(row.total_time),
    bestLap: Number(row.best_lap),
    isRival: Boolean(row.is_rival),
    isWet: false,
    weather: 'clear',
    hasReplay: Boolean(row.replay_path),
    isPlayer: currentUserId != null && Number(row.user_id) === Number(currentUserId),
  };
}

export async function getBoardForMap(db, mapId, currentUserId = null, weather = 'clear') {
  if (!db || typeof db.all !== 'function') return [];
  const w = normalizeLeaderboardWeather(weather);
  await ensureMapRivalsSeeded(db, mapId, w);
  const rows = await db.all(
    `SELECT id, user_id, player_name, build_name, total_time, best_lap, is_rival, is_wet, weather, replay_path
     FROM leaderboard_entries
     WHERE map_id = ? AND weather = ? AND physics_version = ?
     ORDER BY total_time ASC, id ASC
     LIMIT ?`,
    [mapId, w, LEADERBOARD_PHYSICS_VERSION, LEADERBOARD_LIMIT]
  );
  return rows.map((row) => formatLeaderboardRow(row, currentUserId));
}

/**
 * Would this time be the new #1 on the map's board? Call it before inserting the run.
 * The board's seeded rivals count, as they do on screen.
 */
export async function isNewMapRecord(db, mapId, finishTime, weather = 'clear') {
  if (!db || typeof db.get !== 'function' || !(finishTime > 0) || !MAPS.some((m) => m.id === mapId)) return false;
  const w = normalizeLeaderboardWeather(weather);
  await ensureMapRivalsSeeded(db, mapId, w);
  const row = await db.get(
    'SELECT MIN(total_time) AS best FROM leaderboard_entries WHERE map_id = ? AND weather = ? AND physics_version = ?',
    [mapId, w, LEADERBOARD_PHYSICS_VERSION]
  );
  return !row || row.best == null || Number(finishTime) < Number(row.best);
}

/**
 * Record a clean server-authorized finish into leaderboard_entries.
 * If the run ranks inside the top 5 real (non-rival) runs for the map
 * and replayPayload is provided, saves the replay JSON to disk and prunes any
 * replay files that fell out of the top 5. `newRecord`: the run took #1 on the board.
 */
export async function recordServerRaceLeaderboardEntry(db, {
  mapId,
  weather = 'clear',
  isWet = false,
  userId = null,
  playerName = 'PLAYER',
  buildName = 'CUSTOM 4X4',
  finishTime,
  bestLapTime = null,
  totalLaps = 3,
  replayPayload = null,
}) {
  if (!db || !mapId || !Number.isFinite(finishTime) || finishTime <= 0) {
    return { insertedId: null, replaySaved: false, replayPath: null, newRecord: false };
  }
  // Only race maps have boards; dev maps (Proving Ground) and custom maps never do.
  if (!MAPS.some((m) => m.id === mapId)) {
    return { insertedId: null, replaySaved: false, replayPath: null, newRecord: false };
  }

  const w = normalizeLeaderboardWeather(weather, Boolean(isWet));
  const wetFlag = 0;
  const safeName = String(playerName || 'PLAYER').trim().slice(0, 32) || 'PLAYER';
  const safeBuild = String(buildName || 'CUSTOM 4X4').trim().slice(0, 32) || 'CUSTOM 4X4';
  const bestLap = Number.isFinite(bestLapTime) && bestLapTime > 0
    ? Number(bestLapTime)
    : Number(finishTime) / Math.max(1, Number(totalLaps) || 3);
  const newRecord = await isNewMapRecord(db, mapId, Number(finishTime), w);

  const ins = await db.run(
    `INSERT INTO leaderboard_entries (map_id, user_id, player_name, build_name, total_time, best_lap, is_rival, is_wet, weather, replay_path, physics_version)
     VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, NULL, ?)`,
    [mapId, userId ?? null, safeName, safeBuild, Number(finishTime), bestLap, wetFlag, w, LEADERBOARD_PHYSICS_VERSION]
  );
  const insertedId = ins?.lastID ?? null;
  if (!insertedId || typeof db.all !== 'function') {
    return { insertedId, replaySaved: false, replayPath: null, newRecord };
  }

  let replaySaved = false;
  let replayPath = null;

  if (replayPayload) {
    try {
      const realRows = await db.all(
        `SELECT id, total_time, replay_path
         FROM leaderboard_entries
         WHERE map_id = ? AND weather = ? AND physics_version = ? AND is_rival = 0
         ORDER BY total_time ASC, id ASC`,
        [mapId, w, LEADERBOARD_PHYSICS_VERSION]
      );
      const topIds = new Set(realRows.slice(0, TOP_REPLAYS_LIMIT).map((r) => r.id));

      if (topIds.has(insertedId)) {
        const baseDir = getReplaysBaseDir();
        const relDir = path.join(sanitizeSegment(mapId), sanitizeSegment(w));
        const absDir = path.join(baseDir, relDir);
        await fs.mkdir(absDir, { recursive: true });
        const fileName = `entry-${insertedId}.json`;
        const absPath = path.join(absDir, fileName);
        const relPath = path.join(relDir, fileName).replace(/\\/g, '/');

        const fileBody = JSON.stringify({
          version: 1,
          // A replay only plays back under the rules it was recorded with.
          simProtocolVersion: SIM_PROTOCOL_VERSION,
          simCompat: simCompatHash(),
          entryId: insertedId,
          mapId,
          weather: w,
          playerName: safeName,
          buildName: safeBuild,
          finishTime: Number(finishTime),
          bestLapTime: bestLap,
          recordedAt: new Date().toISOString(),
          ...replayPayload,
        });
        await fs.writeFile(absPath, fileBody, 'utf8');
        await db.run('UPDATE leaderboard_entries SET replay_path = ? WHERE id = ?', [relPath, insertedId]);
        replaySaved = true;
        replayPath = relPath;
      }

      // Prune replay files that fell outside the top 5 real runs
      for (const row of realRows.slice(TOP_REPLAYS_LIMIT)) {
        if (!row.replay_path) continue;
        const absOld = path.join(getReplaysBaseDir(), row.replay_path);
        await fs.unlink(absOld).catch(() => {});
        await db.run('UPDATE leaderboard_entries SET replay_path = NULL WHERE id = ?', [row.id]).catch(() => {});
      }
    } catch (err) {
      console.warn('[Leaderboard] Replay disk save/prune warning:', err?.message || err);
    }
  }

  return { insertedId, replaySaved, replayPath, newRecord };
}
