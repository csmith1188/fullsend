// Shared per-map Time Trial leaderboards backed by Express + SQLite3 (read-only on client;
// entries are inserted exclusively by server-verified Time Trial replays).

import { MAPS } from './track-data.js';

function buildFallbackSeedBoard(mapDef) {
  const par = mapDef.parTime || 68;
  return [
    { name: 'APEX GHOST', build: 'PRO SPEC', time: par * 0.94, bestLap: (par * 0.94) / 3, isPlayer: false, isWet: false },
    { name: 'RALLY ACE', build: 'BAJA PRO', time: par * 1.00, bestLap: (par * 1.00) / 3, isPlayer: false, isWet: false },
    { name: 'CANYON KING', build: 'TRAIL RIG', time: par * 1.07, bestLap: (par * 1.07) / 3, isPlayer: false, isWet: false },
    { name: 'DRIFT WOLF', build: 'STREET 4X4', time: par * 1.15, bestLap: (par * 1.15) / 3, isPlayer: false, isWet: false },
    { name: 'ROOKIE SUV', build: 'STOCK 4X4', time: par * 1.24, bestLap: (par * 1.24) / 3, isPlayer: false, isWet: false },
  ];
}

export class LeaderboardStore {
  constructor() {
    this.boards = {};
    for (const m of MAPS) {
      this.boards[m.id] = buildFallbackSeedBoard(m);
    }
  }

  async loadFromServer() {
    if (typeof window !== 'undefined' && window.FULL_SEND_USER && !window.FULL_SEND_USER.isLoggedIn) {
      return;
    }
    try {
      const resp = await fetch('/api/leaderboards', { credentials: 'same-origin' });
      if (resp.status === 401) {
        window.location.href = '/login';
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

  setBoardFromServer(mapId, board) {
    if (mapId && Array.isArray(board)) {
      this.boards[mapId] = board;
    }
  }

  getBoard(mapId) {
    if (!this.boards[mapId]) {
      const def = MAPS.find((m) => m.id === mapId) || MAPS[0];
      this.boards[mapId] = buildFallbackSeedBoard(def);
    }
    return [...this.boards[mapId]].sort((a, b) => a.time - b.time);
  }
}
