/**
 * Lightweight QuizBank markdown → canvas-friendly rich text.
 * Used by garage skill-check and job quiz modals (isomorphic; no DOM).
 *
 * Emits styled blocks/runs so the canvas UI can augment bold, italic, code,
 * strike, headings, lists, quotes, and fenced code — not just strip markers.
 */

const ENTITY_MAP = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '–',
  mdash: '—',
  hellip: '…',
  bull: '•',
  copy: '©',
  reg: '®',
  trade: '™',
};

/** @typedef {{ text: string, bold?: boolean, italic?: boolean, code?: boolean, strike?: boolean, link?: boolean }} MdRun */
/** @typedef {{
 *   type: 'paragraph'|'heading'|'list'|'code'|'quote'|'blank',
 *   runs: MdRun[],
 *   level?: number,
 *   ordered?: boolean,
 *   index?: number
 * }} MdBlock */

function decodeEntities(text) {
  return String(text ?? '').replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (full, token) => {
    if (token[0] === '#') {
      const hex = token[1] === 'x' || token[1] === 'X';
      const code = hex ? parseInt(token.slice(2), 16) : parseInt(token.slice(1), 10);
      if (Number.isFinite(code) && code > 0) {
        try {
          return String.fromCodePoint(code);
        } catch {
          return full;
        }
      }
      return full;
    }
    const key = token.toLowerCase();
    return Object.prototype.hasOwnProperty.call(ENTITY_MAP, key) ? ENTITY_MAP[key] : full;
  });
}

function stripHtmlToMarkdownish(input) {
  let s = String(input ?? '');
  s = s.replace(/\r\n?/g, '\n');
  s = s.replace(/<\s*br\s*\/?\s*>/gi, '\n');
  s = s.replace(/<\s*\/\s*p\s*>/gi, '\n\n');
  s = s.replace(/<\s*p\b[^>]*>/gi, '');
  s = s.replace(/<\s*\/\s*div\s*>/gi, '\n');
  s = s.replace(/<\s*div\b[^>]*>/gi, '');
  s = s.replace(/<\s*li\b[^>]*>/gi, '\n- ');
  s = s.replace(/<\s*\/\s*li\s*>/gi, '');
  s = s.replace(/<\s*\/\s*(ul|ol)\s*>/gi, '\n');
  s = s.replace(/<\s*(ul|ol)\b[^>]*>/gi, '\n');
  s = s.replace(/<\s*h([1-6])\b[^>]*>/gi, (_, n) => `\n${'#'.repeat(Math.min(6, Number(n) || 1))} `);
  s = s.replace(/<\s*\/\s*h[1-6]\s*>/gi, '\n\n');
  s = s.replace(/<\s*pre\b[^>]*>/gi, '\n```\n');
  s = s.replace(/<\s*\/\s*pre\s*>/gi, '\n```\n');
  s = s.replace(/<\s*code\b[^>]*>/gi, '`');
  s = s.replace(/<\s*\/\s*code\s*>/gi, '`');
  s = s.replace(/<\s*(strong|b)\b[^>]*>/gi, '**');
  s = s.replace(/<\s*\/\s*(strong|b)\s*>/gi, '**');
  s = s.replace(/<\s*(em|i)\b[^>]*>/gi, '*');
  s = s.replace(/<\s*\/\s*(em|i)\s*>/gi, '*');
  s = s.replace(/<\s*(s|strike|del)\b[^>]*>/gi, '~~');
  s = s.replace(/<\s*\/\s*(s|strike|del)\s*>/gi, '~~');
  s = s.replace(/<\s*a\b[^>]*>/gi, '');
  s = s.replace(/<\s*\/\s*a\s*>/gi, '');
  s = s.replace(/<\s*img\b[^>]*alt\s*=\s*["']([^"']*)["'][^>]*\/?\s*>/gi, (_, alt) => {
    const label = String(alt || '').trim();
    return label ? `[${label}]` : '[image]';
  });
  s = s.replace(/<\s*img\b[^>]*\/?\s*>/gi, '[image]');
  s = s.replace(/<\s*hr\s*\/?\s*>/gi, '\n---\n');
  s = s.replace(/<\/?[a-zA-Z][^>]*>/g, '');
  return decodeEntities(s);
}

function cloneStyle(style = {}) {
  return {
    bold: Boolean(style.bold),
    italic: Boolean(style.italic),
    code: Boolean(style.code),
    strike: Boolean(style.strike),
    link: Boolean(style.link),
  };
}

function pushRun(runs, text, style) {
  if (!text) return;
  const next = { text: String(text), ...cloneStyle(style) };
  const prev = runs[runs.length - 1];
  if (
    prev &&
    prev.bold === next.bold &&
    prev.italic === next.italic &&
    prev.code === next.code &&
    prev.strike === next.strike &&
    prev.link === next.link
  ) {
    prev.text += next.text;
    return;
  }
  runs.push(next);
}

function applyMarker(style, marker) {
  const out = cloneStyle(style);
  if (marker === '**' || marker === '__') out.bold = !out.bold;
  else if (marker === '*' || marker === '_') out.italic = !out.italic;
  else if (marker === '~~') out.strike = !out.strike;
  return out;
}

function findSingleMarkerClose(src, marker, from) {
  let j = from;
  while (j < src.length) {
    if (src[j] === marker && src[j + 1] !== marker) return j;
    // Skip paired doubles of the same char so * inside **...** isn't confused
    if (src[j] === marker && src[j + 1] === marker) {
      j += 2;
      continue;
    }
    j += 1;
  }
  return -1;
}

/**
 * Parse inline markdown into styled runs. Inline code is preserved as code runs.
 * @param {string} text
 * @param {object} [baseStyle]
 * @returns {MdRun[]}
 */
export function parseInlineMarkdown(text, baseStyle = {}) {
  const src = String(text ?? '');
  const runs = [];
  const style = cloneStyle(baseStyle);
  let i = 0;

  while (i < src.length) {
    // Inline code
    if (src[i] === '`') {
      let j = i + 1;
      while (j < src.length && src[j] !== '`') j += 1;
      if (j < src.length) {
        pushRun(runs, src.slice(i + 1, j), { ...style, code: true });
        i = j + 1;
        continue;
      }
    }

    // Image ![alt](url)
    if (src[i] === '!' && src[i + 1] === '[') {
      const close = src.indexOf(']', i + 2);
      const openParen = close >= 0 ? src.indexOf('(', close + 1) : -1;
      const closeParen = openParen >= 0 ? src.indexOf(')', openParen + 1) : -1;
      if (close > i && openParen === close + 1 && closeParen > openParen) {
        const alt = src.slice(i + 2, close).trim() || '[image]';
        pushRun(runs, alt, { ...style, italic: true });
        i = closeParen + 1;
        continue;
      }
    }

    // Link [text](url)
    if (src[i] === '[') {
      const close = src.indexOf(']', i + 1);
      const openParen = close >= 0 ? src.indexOf('(', close + 1) : -1;
      const closeParen = openParen >= 0 ? src.indexOf(')', openParen + 1) : -1;
      if (close > i && openParen === close + 1 && closeParen > openParen) {
        const label = src.slice(i + 1, close);
        const nested = parseInlineMarkdown(label, { ...style, link: true });
        for (const run of nested) pushRun(runs, run.text, run);
        i = closeParen + 1;
        continue;
      }
    }

    // Autolink <http...>
    if (src[i] === '<' && /^<https?:\/\/[^>]+>/i.test(src.slice(i))) {
      const close = src.indexOf('>', i + 1);
      const url = src.slice(i + 1, close);
      pushRun(runs, url, { ...style, link: true });
      i = close + 1;
      continue;
    }

    // Paired emphasis / strike: parse interior with style, then continue after closer
    const two = src.slice(i, i + 2);
    if (two === '**' || two === '__' || two === '~~') {
      const closer = src.indexOf(two, i + 2);
      if (closer > i + 1) {
        const inner = parseInlineMarkdown(src.slice(i + 2, closer), applyMarker(style, two));
        for (const run of inner) pushRun(runs, run.text, run);
        i = closer + 2;
        continue;
      }
    }
    if ((src[i] === '*' || src[i] === '_') && src[i + 1] !== src[i]) {
      const marker = src[i];
      const closer = findSingleMarkerClose(src, marker, i + 1);
      if (closer > i) {
        const inner = parseInlineMarkdown(src.slice(i + 1, closer), applyMarker(style, marker));
        for (const run of inner) pushRun(runs, run.text, run);
        i = closer + 1;
        continue;
      }
    }

    // Plain character run until next special
    let j = i + 1;
    while (j < src.length) {
      const ch = src[j];
      const nxt = src.slice(j, j + 2);
      if (
        ch === '`' ||
        ch === '[' ||
        (ch === '!' && src[j + 1] === '[') ||
        (ch === '<' && /^<https?:\/\//i.test(src.slice(j))) ||
        nxt === '**' ||
        nxt === '__' ||
        nxt === '~~' ||
        ch === '*' ||
        ch === '_'
      ) {
        break;
      }
      j += 1;
    }
    pushRun(runs, src.slice(i, j), style);
    i = j;
  }

  return runs.length > 0 ? runs : [{ text: '', ...cloneStyle(baseStyle) }];
}

function runsToPlain(runs) {
  return (runs || []).map((r) => r.text).join('');
}

function formatTableRow(line) {
  const trimmed = line.trim().replace(/^\||\|$/g, '');
  const cells = trimmed.split('|').map((c) => c.trim()).filter(Boolean);
  return cells.join('  |  ');
}

function isTableSeparator(line) {
  return /^\s*\|?(\s*:?-+:?\s*\|)+\s*:?-+:?\s*\|?\s*$/.test(line);
}

function makeBlock(type, runs, extra = {}) {
  return { type, runs: runs || [{ text: '' }], ...extra };
}

function normalizeBlocks(blocks) {
  while (blocks.length && blocks[0].type === 'blank') blocks.shift();
  while (blocks.length && blocks[blocks.length - 1].type === 'blank') blocks.pop();
  const out = [];
  for (const block of blocks) {
    if (block.type === 'blank' && out.length && out[out.length - 1].type === 'blank') continue;
    out.push(block);
  }
  return out;
}

/**
 * Parse QuizBank markdown/HTML into styled blocks for canvas rendering.
 * @param {string} source
 * @returns {{ blocks: MdBlock[], plain: string }}
 */
export function parseQuizMarkdown(source) {
  if (source == null) {
    return { blocks: [], plain: '' };
  }

  let raw = stripHtmlToMarkdownish(source);
  if (!raw.trim()) {
    return { blocks: [], plain: '' };
  }

  /** @type {MdBlock[]} */
  const blocks = [];
  const lines = raw.split('\n');
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Fenced code block
    const fenceOpen = line.match(/^\s{0,3}```([^\n`]*)$/);
    if (fenceOpen) {
      i += 1;
      const body = [];
      while (i < lines.length && !/^\s{0,3}```/.test(lines[i])) {
        body.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1; // closing fence
      const codeText = body.join('\n').replace(/\n+$/g, '');
      if (codeText) {
        blocks.push(makeBlock('code', [{ text: codeText, code: true }]));
      }
      continue;
    }

    // Blank line
    if (!line.trim()) {
      blocks.push(makeBlock('blank', [{ text: '' }]));
      i += 1;
      continue;
    }

    // Table
    if (
      line.includes('|') &&
      i + 1 < lines.length &&
      isTableSeparator(lines[i + 1])
    ) {
      blocks.push(makeBlock('paragraph', parseInlineMarkdown(formatTableRow(line), { bold: true })));
      i += 2;
      while (i < lines.length && lines[i].includes('|') && !isTableSeparator(lines[i])) {
        blocks.push(makeBlock('paragraph', parseInlineMarkdown(formatTableRow(lines[i]))));
        i += 1;
      }
      continue;
    }

    const heading = line.match(/^\s{0,3}(#{1,6})\s+(.*)$/);
    if (heading) {
      blocks.push(makeBlock('heading', parseInlineMarkdown(heading[2].trim(), { bold: true }), {
        level: heading[1].length,
      }));
      i += 1;
      continue;
    }

    if (/^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/.test(line)) {
      blocks.push(makeBlock('blank', [{ text: '' }]));
      i += 1;
      continue;
    }

    const bq = line.match(/^\s{0,3}>\s?(.*)$/);
    if (bq) {
      blocks.push(makeBlock('quote', parseInlineMarkdown(bq[1])));
      i += 1;
      continue;
    }

    const ul = line.match(/^\s{0,3}[-*+]\s+(.*)$/);
    if (ul) {
      blocks.push(makeBlock('list', parseInlineMarkdown(ul[1]), { ordered: false }));
      i += 1;
      continue;
    }

    const ol = line.match(/^\s{0,3}(\d+)[.)]\s+(.*)$/);
    if (ol) {
      blocks.push(makeBlock('list', parseInlineMarkdown(ol[2]), {
        ordered: true,
        index: Number(ol[1]) || 1,
      }));
      i += 1;
      continue;
    }

    // Indented code line(s)
    if (/^(?: {4}|\t)/.test(line)) {
      const body = [];
      while (i < lines.length && /^(?: {4}|\t|\s*$)/.test(lines[i])) {
        if (!lines[i].trim()) {
          if (body.length) body.push('');
          i += 1;
          // stop on blank that ends the indented block if next isn't indented
          if (i >= lines.length || !/^(?: {4}|\t)/.test(lines[i])) break;
          continue;
        }
        body.push(lines[i].replace(/^(?: {4}|\t)/, ''));
        i += 1;
      }
      blocks.push(makeBlock('code', [{ text: body.join('\n'), code: true }]));
      continue;
    }

    // Paragraph: merge consecutive plain lines
    const para = [line];
    i += 1;
    while (i < lines.length) {
      const next = lines[i];
      if (!next.trim()) break;
      if (/^\s{0,3}```/.test(next)) break;
      if (/^\s{0,3}#{1,6}\s+/.test(next)) break;
      if (/^\s{0,3}>\s?/.test(next)) break;
      if (/^\s{0,3}[-*+]\s+/.test(next)) break;
      if (/^\s{0,3}\d+[.)]\s+/.test(next)) break;
      if (/^(?: {4}|\t)/.test(next)) break;
      if (next.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1])) break;
      para.push(next);
      i += 1;
    }
    blocks.push(makeBlock('paragraph', parseInlineMarkdown(para.join(' '))));
  }

  const normalized = normalizeBlocks(blocks);
  const plain = blocksToPlain(normalized);
  return { blocks: normalized, plain };
}

function blocksToPlain(blocks) {
  const lines = [];
  for (const block of blocks) {
    if (block.type === 'blank') {
      lines.push('');
      continue;
    }
    if (block.type === 'code') {
      if (lines.length && lines[lines.length - 1] !== '') lines.push('');
      lines.push(runsToPlain(block.runs));
      lines.push('');
      continue;
    }
    if (block.type === 'list') {
      const prefix = block.ordered ? `${block.index || 1}. ` : '• ';
      lines.push(prefix + runsToPlain(block.runs));
      continue;
    }
    if (block.type === 'quote') {
      lines.push(runsToPlain(block.runs));
      continue;
    }
    lines.push(runsToPlain(block.runs));
  }
  return lines
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/^\n+/, '')
    .replace(/\n+$/, '');
}

/**
 * Convert QuizBank markdown/HTML to plain display text (no markers).
 * @param {string} source
 * @returns {string}
 */
export function formatQuizMarkdown(source) {
  return parseQuizMarkdown(source).plain;
}

export default formatQuizMarkdown;
