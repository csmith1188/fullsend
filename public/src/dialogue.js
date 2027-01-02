// NPC dialogue: one editable text file per conversation, typewriter playback,
// and speaker ids for full-size portraits. Parse and playback are isomorphic;
// the browser loads files and draws the window.

export const DIALOGUE_DIR = 'data/dialogue';
export const TYPE_CHARS_PER_SEC = 42;

/** Seconds after this frame at which each newly typed letter or digit sounds; spaces and punctuation are silent. */
export function typedLetterOffsets(typed, charsPerSec = TYPE_CHARS_PER_SEC) {
  const offsets = [];
  const text = String(typed || '');
  for (let i = 0; i < text.length; i++) {
    if (/[\p{L}\p{N}]/u.test(text[i])) offsets.push(i / charsPerSec);
  }
  return offsets;
}

export const SPEAKERS = Object.freeze({
  pit_girl: Object.freeze({
    id: 'pit_girl',
    name: 'Pit Girl',
    aliases: Object.freeze(['pit girl', 'pitgirl', 'pit_girl']),
  }),
  gravel: Object.freeze({
    id: 'gravel',
    name: 'Gravel',
    aliases: Object.freeze(['gravel', 'rocky', 'gravel rocky rhodes', 'gravel "rocky" rhodes']),
  }),
  dusty: Object.freeze({
    id: 'dusty',
    name: 'Dusty',
    aliases: Object.freeze(['dustin', 'dusty', 'david', 'dustin dusty rhodes', 'dustin "dusty" rhodes']),
  }),
  mark: Object.freeze({
    id: 'mark',
    name: 'Mark',
    aliases: Object.freeze(['mark', 'mark rhodes', 'mark "no relation" rhodes']),
  }),
  ace: Object.freeze({
    id: 'ace',
    name: 'Ace',
    aliases: Object.freeze(['ace', 'noboru', 'noboru ace sakamichi', 'noboru "ace" sakamichi']),
  }),
  county_fair: Object.freeze({
    id: 'county_fair',
    name: 'Ms. County Fair',
    aliases: Object.freeze(['county fair', 'ms county fair', 'mrs county fair', 'ms. county fair', 'mrs. county fair', 'derby girl']),
  }),
  viper: Object.freeze({
    id: 'viper',
    name: 'Viper',
    aliases: Object.freeze(['veronica', 'veronica lane', 'veronica viper lane']),
  }),
  shortcut: Object.freeze({
    id: 'shortcut',
    name: 'Shortcut',
    aliases: Object.freeze(['miles', 'miles cutter', 'miles shortcut cutter']),
  }),
  wrecker: Object.freeze({
    id: 'wrecker',
    name: 'Wrecker',
    aliases: Object.freeze(['rusty', 'rusty rutt', 'rusty wrecker rutt']),
  }),
  ironclad: Object.freeze({
    id: 'ironclad',
    name: 'Ironclad',
    aliases: Object.freeze(['mack', 'mack steele', 'mack ironclad steele']),
  }),
});

export function speakerKey(raw) {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[_-]+/g, ' ')
    .replace(/["']/g, '')
    .replace(/\s+/g, ' ');
}

/** Known speaker with a portrait, or a name-only stand-in, or null when empty. */
export function resolveSpeaker(raw) {
  const name = String(raw || '').trim();
  if (!name) return null;
  const key = speakerKey(name);
  for (const speaker of Object.values(SPEAKERS)) {
    if (speaker.id === key.replace(/ /g, '_') || speakerKey(speaker.name) === key || speaker.aliases.includes(key)) {
      return speaker;
    }
  }
  return { id: '', name, aliases: [] };
}

export function portraitPath(speakerId, small = false) {
  if (!speakerId || !SPEAKERS[speakerId]) return null;
  return small ? `assets/ui43/dialogue-${speakerId}.png` : `assets/gfx/dialogue/${speakerId}.png`;
}

/**
 * Dialogue file format:
 *   # comments
 *   speaker: Pit Girl
 *
 *   First page, wrapped by the window.
 *
 *   Second page.
 *
 *   [Gravel]
 *   A later page can switch speaker.
 *
 * Blank lines and --- split pages. An empty speaker draws no portrait.
 */
export function parseDialogueText(text) {
  const lines = String(text || '').replace(/^\uFEFF/, '').split(/\r?\n/);
  let speaker = '';
  const pages = [];
  let buf = [];
  let pageSpeaker = null;

  const flush = () => {
    const body = buf.join('\n').trim();
    buf = [];
    if (!body) return;
    pages.push({ speaker: pageSpeaker != null ? pageSpeaker : speaker, text: body });
    pageSpeaker = null;
  };

  for (const raw of lines) {
    const line = raw.replace(/\s+$/, '');
    if (/^\s*#/.test(line)) continue;
    const named = /^\s*speaker\s*:\s*(.*)$/i.exec(line);
    if (named) {
      flush();
      speaker = named[1].trim();
      continue;
    }
    const tag = /^\s*\[([^\]]+)\]\s*$/.exec(line);
    if (tag) {
      flush();
      pageSpeaker = tag[1].trim();
      continue;
    }
    if (/^\s*---\s*$/.test(line) || line.trim() === '') {
      if (buf.some((part) => part.trim())) flush();
      continue;
    }
    buf.push(line);
  }
  flush();
  return { speaker, pages };
}

export function dialogueFromParts(speaker, parts) {
  const who = String(speaker || '').trim();
  const pages = (parts || [])
    .map((part) => String(part || '').trim())
    .filter(Boolean)
    .map((text) => ({ speaker: who, text }));
  return { speaker: who, pages };
}

export function dialogueFileUrl(id) {
  const clean = String(id || '').trim().replace(/\.txt$/i, '');
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(clean)) return '';
  return `${DIALOGUE_DIR}/${clean}.txt`;
}

export class DialogueSession {
  constructor(script, { charsPerSec = TYPE_CHARS_PER_SEC } = {}) {
    this.pages = Array.isArray(script && script.pages) ? script.pages.filter((p) => p && String(p.text || '').trim()) : [];
    this.defaultSpeaker = (script && script.speaker) || '';
    this.charsPerSec = charsPerSec;
    this.pageIndex = 0;
    this.shown = 0;
    this.carry = 0;
    this.done = this.pages.length === 0;
    this.onClose = null;
  }

  get active() {
    return !this.done && this.pages.length > 0;
  }

  currentPage() {
    return this.pages[this.pageIndex] || null;
  }

  pageText() {
    const page = this.currentPage();
    return page ? String(page.text || '') : '';
  }

  pageComplete() {
    return this.shown >= this.pageText().length;
  }

  speakerRaw() {
    const page = this.currentPage();
    return (page && page.speaker) || this.defaultSpeaker || '';
  }

  /** Types on by dt seconds and returns the characters that appeared. */
  update(dt) {
    if (!this.active || this.pageComplete()) return '';
    this.carry += Math.max(0, Number(dt) || 0) * this.charsPerSec;
    const add = Math.floor(this.carry);
    if (add <= 0) return '';
    this.carry -= add;
    const from = this.shown;
    this.shown = Math.min(this.pageText().length, from + add);
    return this.pageText().slice(from, this.shown);
  }

  revealAll() {
    this.shown = this.pageText().length;
    this.carry = 0;
  }

  /** First press finishes the page; the next press goes on, or closes after the last page. */
  advance() {
    if (!this.active) return false;
    if (!this.pageComplete()) {
      this.revealAll();
      return true;
    }
    if (this.pageIndex + 1 < this.pages.length) {
      this.pageIndex += 1;
      this.shown = 0;
      this.carry = 0;
      return true;
    }
    this.close();
    return true;
  }

  close() {
    if (this.done) return;
    this.done = true;
    if (typeof this.onClose === 'function') this.onClose();
  }

  view() {
    if (!this.active) return null;
    const raw = this.speakerRaw();
    const speaker = resolveSpeaker(raw);
    const text = this.pageText();
    return {
      speakerId: speaker && speaker.id ? speaker.id : '',
      speakerName: speaker ? speaker.name : '',
      visibleText: text.slice(0, this.shown),
      pageComplete: this.pageComplete(),
      pageIndex: this.pageIndex,
      pageCount: this.pages.length,
    };
  }
}
