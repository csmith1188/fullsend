// Ledger menu controller (browser): fetches the itemized server ledger and applies
// client-side category filters. Totals use the server's all-time per-category sums,
// so they stay correct even past the newest-500 line-item page.

import { LEDGER_CATEGORIES, MONTH_NAMES } from './career-calendar.js';
import { openFormbarLogin } from './auth-client.js';

const CATEGORY_BY_ID = Object.fromEntries(LEDGER_CATEGORIES.map((c) => [c.id, c]));

function emptySums() {
  const out = {};
  for (const c of LEDGER_CATEGORIES) out[c.id] = { in: 0, out: 0, count: 0 };
  return out;
}

export function formatLedgerDate(row) {
  const mon = MONTH_NAMES[row.month] || '???';
  const h24 = Math.max(0, Math.min(24, Number(row.hour) || 0)) % 24;
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  const mm = String(Math.max(0, Number(row.minute) || 0)).padStart(2, '0');
  const year = (Number(row.yearOffset) || 0) > 0 ? ` Y${(Number(row.yearOffset) || 0) + 1}` : '';
  return `${mon} ${row.day}${year} ${h12}:${mm}${h24 < 12 ? 'AM' : 'PM'}`;
}

export function formatSignedMoney(amount) {
  const n = Math.round(Number(amount) || 0);
  const abs = Math.abs(n).toLocaleString();
  if (n > 0) return `+$${abs}`;
  if (n < 0) return `-$${abs}`;
  return '$0';
}

export class LedgerController {
  constructor() {
    this.enabled = new Set(LEDGER_CATEGORIES.map((c) => c.id));
    this.entries = [];
    this.sums = emptySums();
    this.totalCount = 0;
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
      const resp = await fetch('/api/ledger', { credentials: 'same-origin' });
      if (resp.status === 401) {
        openFormbarLogin({ fallbackToRedirect: false });
        throw new Error('Session expired. Please log in with Formbar.');
      }
      const data = await resp.json().catch(() => null);
      if (!resp.ok || !data || !data.ok) {
        throw new Error((data && data.error) || `Ledger failed to load (HTTP ${resp.status}).`);
      }
      if (seq !== this._loadSeq) return;
      this.entries = Array.isArray(data.entries) ? data.entries : [];
      this.sums = { ...emptySums(), ...(data.categories || {}) };
      this.totalCount = Number(data.totalCount) || this.entries.length;
    } catch (err) {
      if (seq !== this._loadSeq) return;
      this.error = String((err && err.message) || 'Ledger failed to load.');
    } finally {
      if (seq === this._loadSeq) {
        this.loading = false;
        this._viewCache = null;
      }
    }
  }

  isEnabled(id) {
    return this.enabled.has(id);
  }

  toggle(id) {
    if (!CATEGORY_BY_ID[id]) return;
    if (this.enabled.has(id)) this.enabled.delete(id);
    else this.enabled.add(id);
    this._viewCache = null;
  }

  /** ALL chip: turn everything on, or everything off when already all on. */
  toggleAll() {
    if (this.enabled.size === LEDGER_CATEGORIES.length) this.enabled.clear();
    else this.enabled = new Set(LEDGER_CATEGORIES.map((c) => c.id));
    this._viewCache = null;
  }

  /** Chip list: index 0 is ALL, then one per category. */
  getChips() {
    const allOn = this.enabled.size === LEDGER_CATEGORIES.length;
    return [
      { id: 'ALL', label: 'ALL', color: '#ffffff', active: allOn },
      ...LEDGER_CATEGORIES.map((c) => ({ id: c.id, label: c.label, color: c.color, active: this.enabled.has(c.id) })),
    ];
  }

  toggleChip(idx) {
    const chip = this.getChips()[idx];
    if (!chip) return;
    if (chip.id === 'ALL') this.toggleAll();
    else this.toggle(chip.id);
  }

  getView() {
    if (this._viewCache) return this._viewCache;
    let grossIn = 0;
    let out = 0;
    const perCategory = [];
    for (const c of LEDGER_CATEGORIES) {
      if (!this.enabled.has(c.id)) continue;
      const s = this.sums[c.id] || { in: 0, out: 0, count: 0 };
      grossIn += s.in;
      out += s.out;
      perCategory.push({ id: c.id, label: c.label, color: c.color, in: s.in, out: s.out, net: s.in - s.out, count: s.count });
    }
    const rows = this.entries
      .filter((e) => this.enabled.has(e.category))
      .map((e) => {
        const cat = CATEGORY_BY_ID[e.category] || { label: e.category, color: '#ffffff' };
        return {
          id: e.id,
          date: formatLedgerDate(e),
          label: e.qty > 1 ? `${e.label} x${e.qty}` : e.label,
          categoryLabel: cat.label,
          color: cat.color,
          amount: e.amount,
          amountText: formatSignedMoney(e.amount),
        };
      });
    this._viewCache = {
      chips: this.getChips(),
      totals: { net: grossIn - out, grossIn, out, perCategory },
      rows,
      loading: this.loading,
      error: this.error,
      truncated: this.totalCount > this.entries.length,
      totalCount: this.totalCount,
    };
    return this._viewCache;
  }
}
