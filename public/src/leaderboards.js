// Shared per-map Time Trial leaderboards backed by Express + SQLite3 (read-only on client;
// entries are inserted exclusively by server-verified Time Trial replays).

import { MAPS } from './track-data.js';
import { openFormbarLogin } from './auth-client.js';

export const LEADERBOARD_WEATHERS = ['clear', 'rain', 'night', 'hell'];

export const WEATHER_PAR_MULT = {
  clear: 1.0,
  rain: 1.08,
  night: 1.04,
  hell: 1.14,
};

export function normalizeLeaderboardWeather(weather, isWet = false) {
  if (typeof weather === 'boolean') {
    return weather ? 'rain' : 'clear';
  }
  if (typeof weather === 'string') {
    const key = weather.trim().toLowerCase();
    if (key === 'wet' || key === 'rain') return 'rain';
    if (key === 'night') return 'night';
    if (key === 'hell') return 'hell';
    if (key === 'clear' || key === 'dry') return 'clear';
  }
  return isWet ? 'rain' : 'clear';
}

function buildFallbackSeedBoard(mapDef, weather = 'clear') {
  const w = normalizeLeaderboardWeather(weather);
  const isWet = w === 'rain' || w === 'hell';
  const basePar = mapDef.parTime || 68;
  const par = basePar * (WEATHER_PAR_MULT[w] || 1.0);
  return [
    { name: 'APEX GHOST', build: 'PRO SPEC', time: par * 0.94, bestLap: (par * 0.94) / 3, isPlayer: false, isWet, weather: w },
    { name: 'RALLY ACE', build: 'BAJA PRO', time: par * 1.00, bestLap: (par * 1.00) / 3, isPlayer: false, isWet, weather: w },
    { name: 'CANYON KING', build: 'TRAIL RIG', time: par * 1.07, bestLap: (par * 1.07) / 3, isPlayer: false, isWet, weather: w },
    { name: 'DRIFT WOLF', build: 'STREET 4X4', time: par * 1.15, bestLap: (par * 1.15) / 3, isPlayer: false, isWet, weather: w },
    { name: 'ROOKIE SUV', build: 'STOCK 4X4', time: par * 1.24, bestLap: (par * 1.24) / 3, isPlayer: false, isWet, weather: w },
  ];
}

export class LeaderboardStore {
  constructor() {
    this.boardsByWeather = {
      clear: {},
      rain: {},
      night: {},
      hell: {},
    };
    this.boards = this.boardsByWeather.clear;
    this.wetBoards = this.boardsByWeather.rain;

    for (const w of LEADERBOARD_WEATHERS) {
      for (const m of MAPS) {
        this.boardsByWeather[w][m.id] = buildFallbackSeedBoard(m, w);
      }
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
      if (data && data.weatherBoards && typeof data.weatherBoards === 'object') {
        for (const w of LEADERBOARD_WEATHERS) {
          const wBoards = data.weatherBoards[w];
          if (!wBoards || typeof wBoards !== 'object') continue;
          for (const m of MAPS) {
            if (Array.isArray(wBoards[m.id]) && wBoards[m.id].length > 0) {
              this.boardsByWeather[w][m.id] = wBoards[m.id];
            }
          }
        }
      }
      if (data && data.boards) {
        for (const m of MAPS) {
          if (Array.isArray(data.boards[m.id]) && data.boards[m.id].length > 0) {
            this.boardsByWeather.clear[m.id] = data.boards[m.id];
          }
        }
      }
    } catch (err) {
      console.error('Failed to load leaderboards from server:', err);
    }
  }

  setBoardFromServer(mapId, board, weather = 'clear') {
    if (mapId && Array.isArray(board)) {
      const w = normalizeLeaderboardWeather(weather);
      this.boardsByWeather[w][mapId] = board;
    }
  }

  getBoard(mapId, weather = 'clear') {
    const w = normalizeLeaderboardWeather(weather);
    const store = this.boardsByWeather[w] || this.boardsByWeather.clear;
    if (!store[mapId]) {
      const def = MAPS.find((m) => m.id === mapId) || MAPS[0];
      store[mapId] = buildFallbackSeedBoard(def, w);
    }
    return [...store[mapId]].sort((a, b) => a.time - b.time);
  }
}
