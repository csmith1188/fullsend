// Trophy Room controller (browser): fetches cup trophies, career stats and the
// contest win history from GET /api/trophy-room and shapes them for canvas-ui.

import { MONTH_NAMES } from './career-calendar.js';
import {
  CUPS, CUP_CLASS_LIST, CUP_TROPHY_METAL, MAPS, getCupById, getCupClassById,
} from './track-data.js';
import { openFormbarLogin } from './auth-client.js';

const MAP_NAME_BY_ID = Object.fromEntries(MAPS.map((m) => [m.id, m.name]));

function formatWinDate(row) {
  const mon = MONTH_NAMES[row.month] || '???';
  const yo = Number(row.yearOffset) || 0;
  return `${mon} ${row.day}${yo > 0 ? ` Y${yo + 1}` : ''}`;
}

export class TrophyRoomController {
  constructor() {
    this.data = null;
    this.loading = false;
    this.error = '';
    this._loadSeq = 0;
    this._viewCache = null;
  }

  async load() {
    const seq = ++this._loadSeq;
    this.loading = true;
    this.error = '';
    this._viewCache = null;
    try {
      const resp = await fetch('/api/trophy-room', { credentials: 'same-origin' });
      if (resp.status === 401) {
        openFormbarLogin({ fallbackToRedirect: false });
        throw new Error('Session expired. Please log in with Formbar.');
      }
      const data = await resp.json().catch(() => null);
      if (!resp.ok || !data || !data.ok) {
        throw new Error((data && data.error) || `Trophy Room failed to load (HTTP ${resp.status}).`);
      }
      if (seq !== this._loadSeq) return;
      this.data = data;
    } catch (err) {
      if (seq !== this._loadSeq) return;
      this.error = String((err && err.message) || 'Trophy Room failed to load.');
    } finally {
      if (seq === this._loadSeq) {
        this.loading = false;
        this._viewCache = null;
      }
    }
  }

  getView() {
    if (this._viewCache) return this._viewCache;
    const data = this.data || {};
    const clears = data.cupClears || {};
    const cups = CUPS.map((cup) => {
      const entry = clears[cup.id] || {};
      const classes = CUP_CLASS_LIST.map((cls) => ({
        id: cls.id,
        label: cls.label,
        color: cls.color,
        count: Math.max(0, Math.floor(Number(entry[cls.id]) || 0)),
      }));
      return {
        cup,
        metal: CUP_TROPHY_METAL[cup.id] || 'bronze',
        won: classes.some((c) => c.count > 0),
        classes,
      };
    });
    const s = data.stats || {};
    const num = (v) => Math.max(0, Math.floor(Number(v) || 0));
    const stats = [
      { label: 'CONTESTS ENTERED', value: num(s.contestsEntered) },
      { label: 'CONTESTS WON', value: num(s.contestsWon) },
      { label: 'TOURNAMENTS ENTERED', value: num(s.tournamentsEntered) },
      { label: 'TOURNAMENTS WON', value: num(s.tournamentsWon) },
      { label: '#1 TIME TRIAL RECORDS', value: num(s.recordsHeld) },
    ];
    const rows = (Array.isArray(data.contestWins) ? data.contestWins : []).map((w) => {
      const cup = getCupById(w.cupId);
      const cls = getCupClassById(w.classId);
      const payout = Math.max(0, Math.round(Number(w.payout) || 0));
      return {
        date: formatWinDate(w),
        cupName: cup.shortName || cup.name,
        cupColor: cup.color,
        cup,
        trackName: MAP_NAME_BY_ID[w.mapId] || 'UNKNOWN TRACK',
        classLabel: cls.label,
        classColor: cls.color,
        prizeText: payout > 0 ? `+$${payout.toLocaleString()}` : '—',
      };
    });
    this._viewCache = {
      cups, stats, rows, loading: this.loading, error: this.error,
    };
    return this._viewCache;
  }
}
