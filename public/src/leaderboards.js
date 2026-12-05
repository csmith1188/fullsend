// Shared per-map Time Trial leaderboards backed by Express + SQLite3 (read-only on client;
// entries are inserted exclusively by server-verified Time Trial replays).

import { MAPS } from './track-data.js';
import { openFormbarLogin } from './auth-client.js';

function buildFallbackSeedBoard(mapDef, isWet = false) {
  const basePar = mapDef.parTime || 68;
  const par = isWet ? basePar * 1.08 : basePar;
  return [
    { name: 'APEX GHOST', build: 'PRO SPEC', time: par * 0.94, bestLap: (par * 0.94) / 3, isPlayer: false, isWet },
    { name: 'RALLY ACE', build: 'BAJA PRO', time: par * 1.00, bestLap: (par * 1.00) / 3, isPlayer: false, isWet },
    { name: 'CANYON KING', build: 'TRAIL RIG', time: par * 1.07, bestLap: (par * 1.07) / 3, isPlayer: false, isWet },
    { name: 'DRIFT WOLF', build: 'STREET 4X4', time: par * 1.15, bestLap: (par * 1.15) / 3, isPlayer: false, isWet },
    { name: 'ROOKIE SUV', build: 'STOCK 4X4', time: par * 1.24, bestLap: (par * 1.24) / 3, isPlayer: false, isWet },
  ];
}

export class LeaderboardStore {
  constructor() {
    this.boards = {};
    this.wetBoards = {};
    for (const m of MAPS) {
      this.boards[m.id] = buildFallbackSeedBoard(m, false);
      this.wetBoards[m.id] = buildFallbackSeedBoard(m, true);
    }
  }

  async loadFromServer() {
    if (typeof window !== 'undefined' && window.FULL_SEND_USER && !window.FULL_SEND_USER.isLoggedIn) {
      return;
    }
    try {
      const resp = await fetch('/api/leaderboards', { credentials: 'same-origin' });
      if (resp.status === 401) {
        openFormbarLogin({ fallbackToRedirect: false });
        return;
      }
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const data = await resp.json();
      if (data && data.boards) {
        for (const m of MAPS) {
          if (Array.isArray(data.boards[m.id]) && data.boards[m.id].length > 0) {
            this.boards[m.id] = data.boards[m.id];
          }
        }
      }
    } catch (err) {
      console.error('Failed to load leaderboards from server:', err);
    }
  }

  setBoardFromServer(mapId, board, isWet = false) {
    if (mapId && Array.isArray(board)) {
      if (isWet) {
        this.wetBoards[mapId] = board;
      } else {
        this.boards[mapId] = board;
      }
    }
  }

  getBoard(mapId, isWet = false) {
    const store = isWet ? this.wetBoards : this.boards;
    if (!store[mapId]) {
      const def = MAPS.find((m) => m.id === mapId) || MAPS[0];
      store[mapId] = buildFallbackSeedBoard(def, isWet);
    }
    return [...store[mapId]].sort((a, b) => a.time - b.time);
  }
}
