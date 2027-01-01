// Teacher Developer Console (browser-only). Toggled with the ` (Backquote) key.
// Holds input/history state; canvas-ui.js draws it. Save-changing commands go to
// POST /api/teacher/dev, which re-checks teacher permissions server-side.

const MAX_LOG_LINES = 200;
const MAX_INPUT = 256;

export const DEV_CONSOLE_HELP = [
  'STATUS               show date, time, money',
  'TIME 18:30 | 6PM     set the clock (no day roll)',
  'DATE 7/4 [YEAR]      set the calendar date (year 1 = first career year)',
  'DAY [N] | DAY -N     end N days with normal processing, or go back N days',
  'MONEY 5000 | +500    set or adjust cash',
  'WEATHER [STORM|RAIN|SNOW|SNOWSTORM|FOG|HELL|CLEAR]  reroll the forecast, or set today now',
  'UNLOCK               clear the career soft-lock',
  'TIMESCALE N          open-world minutes per real second (0 pauses; this session)',
  'PRACTICE <MAP> [WEATHER]   free run on a map; PRACTICE LIST for maps',
  'TIMETRIAL <MAP>      start a Time Trial (TT works too)',
  'CONTEST <MAP|CUP> [LOW|STD|HIGH]    start a Contest on any day',
  'TOURNAMENT <CUP> [LOW|STD|HIGH]     start a Tournament on any day',
  'PROVING [SECTOR]     physics test map as Practice; PROVING LIST for sectors',
  'PGRESET              back to the start of the current Proving Ground sector',
  'PGOVERLAY            toggle the physics readout (Proving Ground only)',
  'ENDLESS [CHUNK] [SEED] stream 1024 chunks as Practice; ENDLESS LIST for ids',
  'ENDLESSOVERLAY       toggle the endless chunk debug overlay',
  'BOT [TEMPLATE]       add a bot; omit TEMPLATE for a random STANDARD racer',
  'BOT LIST             list vehicle template ids',
  'DIALOGUE "Pit Girl","line 1","line 2"   show the NPC message window',
  'DIALOGUE FILE <id> | DIALOGUE LIST     play or list public/data/dialogue/*.txt',
  'CVAR HELP | NAME [VALUE] | RESET       session physics tuning (teacher; not online)',
  'CLEAR | CLOSE        clear log / close console (also ` or ESC)',
];

export class DevConsole {
  /**
   * @param {object} opts
   * @param {(player: object) => void} opts.onPlayer  apply returned server save
   * @param {(cmd: string, args: string[]) => (string|null)} [opts.onLocal]  local command hook; return a message or null if unhandled
   * @param {(cmd: string, args: string[], data: object) => (void|Promise<void>)} [opts.onApplied]  after a successful server command
   */
  constructor({ onPlayer, onLocal, onApplied } = {}) {
    this.isOpen = false;
    this.input = '';
    this.lines = [{ text: 'FULL SEND DEV CONSOLE  -  type HELP', kind: 'info' }];
    this.history = [];
    this.historyIdx = -1;
    this.busy = false;
    this.onPlayer = onPlayer || (() => {});
    this.onLocal = onLocal || (() => null);
    this.onApplied = onApplied || (() => {});
  }

  open() { this.isOpen = true; this.historyIdx = -1; }
  close() { this.isOpen = false; }
  toggle() { if (this.isOpen) this.close(); else this.open(); }

  log(text, kind = 'info') {
    for (const line of String(text).split('\n')) this.lines.push({ text: line, kind });
    if (this.lines.length > MAX_LOG_LINES) this.lines.splice(0, this.lines.length - MAX_LOG_LINES);
  }

  /** Returns true when the key was consumed. Call only while open. */
  handleKeyDown(e) {
    if (e.code === 'Backquote' || e.code === 'Escape') {
      this.close();
      return true;
    }
    if (e.code === 'Enter' || e.code === 'NumpadEnter') {
      if (!e.repeat) this.submit();
      return true;
    }
    if (e.code === 'Backspace') {
      this.input = this.input.slice(0, -1);
      return true;
    }
    if (e.code === 'ArrowUp' || e.code === 'ArrowDown') {
      if (!this.history.length) return true;
      if (e.code === 'ArrowUp') {
        this.historyIdx = this.historyIdx < 0 ? this.history.length - 1 : Math.max(0, this.historyIdx - 1);
      } else if (this.historyIdx >= 0) {
        this.historyIdx += 1;
        if (this.historyIdx >= this.history.length) this.historyIdx = -1;
      }
      this.input = this.historyIdx >= 0 ? this.history[this.historyIdx] : '';
      return true;
    }
    if (e.key && e.key.length === 1 && !e.ctrlKey && !e.metaKey && this.input.length < MAX_INPUT) {
      this.input += e.key;
    }
    return true;
  }

  async submit() {
    const raw = this.input.trim();
    this.input = '';
    this.historyIdx = -1;
    if (!raw) return;
    if (this.history[this.history.length - 1] !== raw) this.history.push(raw);
    this.log(`> ${raw}`, 'cmd');

    const tokens = tokenizeConsole(raw);
    const cmd = (tokens[0] || '').toLowerCase();
    const args = tokens.slice(1);

    if (cmd === 'help' || cmd === '?') { this.log(DEV_CONSOLE_HELP.join('\n'), 'info'); return; }
    if (cmd === 'clear' || cmd === 'cls') { this.lines = []; return; }
    if (cmd === 'close' || cmd === 'exit') { this.close(); return; }

    const local = this.onLocal(cmd, args);
    if (local != null) { this.log(local, 'ok'); return; }

    if (this.busy) { this.log('Busy - wait for the previous command.', 'err'); return; }
    this.busy = true;
    try {
      const resp = await fetch('/api/teacher/dev', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ command: cmd, args }),
      });
      const data = await resp.json().catch(() => null);
      if (!resp.ok || !data || !data.ok) {
        this.log((data && data.error) || `Request failed (${resp.status})`, 'err');
        return;
      }
      if (data.player) this.onPlayer(data.player);
      await this.onApplied(cmd, args, data);
      if (data.message) this.log(data.message, 'ok');
    } catch (err) {
      this.log(`Network error: ${err && err.message ? err.message : err}`, 'err');
    } finally {
      this.busy = false;
    }
  }

  /** Snapshot for the canvas renderer. */
  viewModel() {
    return { lines: this.lines, input: this.input, busy: this.busy };
  }
}

/** Split a console line into tokens. Quotes keep spaces; commas separate arguments. */
export function tokenizeConsole(raw) {
  const s = String(raw || '').trim();
  const tokens = [];
  let i = 0;
  while (i < s.length) {
    while (i < s.length && (s[i] === ' ' || s[i] === '\t' || s[i] === ',')) i += 1;
    if (i >= s.length) break;
    if (s[i] === '"') {
      i += 1;
      let token = '';
      while (i < s.length && s[i] !== '"') {
        if (s[i] === '\\' && i + 1 < s.length) {
          token += s[i + 1];
          i += 2;
        } else {
          token += s[i];
          i += 1;
        }
      }
      if (s[i] === '"') i += 1;
      tokens.push(token);
    } else {
      let token = '';
      while (i < s.length && s[i] !== ' ' && s[i] !== '\t' && s[i] !== ',') {
        token += s[i];
        i += 1;
      }
      tokens.push(token);
    }
  }
  return tokens;
}
