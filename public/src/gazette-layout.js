// Gazette page geometry in the 1448x1086 template pixels, plus column text flow.
// Display only: not a rule module.

export const GAZETTE_IMG_W = 1448;
export const GAZETTE_IMG_H = 1086;

export const GAZETTE_FRONT = Object.freeze({
  date: { x: 56, y: 188, w: 1336, h: 34 },
  headline: { x: 56, y: 246, w: 1336, h: 136 },
  columns: [
    { x: 52, y: 404, w: 426, h: 630 },
    { x: 506, y: 404, w: 436, h: 630 },
    { x: 970, y: 404, w: 426, h: 630 },
  ],
});

export const GAZETTE_BACK = Object.freeze({
  columns: [
    { x: 52, y: 48, w: 426, h: 986 },
    { x: 506, y: 48, w: 436, h: 986 },
    { x: 970, y: 48, w: 426, h: 986 },
  ],
});

export function wrapGazetteLines(text, maxW, measure) {
  const lines = [];
  const paragraphs = String(text || '').split(/\n+/);
  for (const para of paragraphs) {
    const words = para.trim().split(/\s+/).filter(Boolean);
    if (!words.length) {
      lines.push('');
      continue;
    }
    let line = '';
    for (const word of words) {
      const test = line ? `${line} ${word}` : word;
      if (line && measure(test) > maxW) {
        lines.push(line);
        line = word;
      } else {
        line = test;
      }
    }
    if (line) lines.push(line);
    lines.push('');
  }
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

/** Fill front columns, then back columns. Returns { pages: [frontLinesPerCol, backLinesPerCol?] }. */
export function paginateGazetteBody(body, { lineH, measure, frontCols, backCols }) {
  const pages = [];
  const colsFor = (defs) => defs.map((c) => ({ ...c, lines: [], maxLines: Math.max(1, Math.floor(c.h / lineH)) }));
  let page = { side: 'front', cols: colsFor(frontCols) };
  let col = 0;
  const minW = Math.min(...frontCols.map((c) => c.w), ...backCols.map((c) => c.w));
  const lines = wrapGazetteLines(body, minW, measure);
  const pushPage = () => {
    pages.push(page);
  };
  const nextSlot = () => {
    col += 1;
    if (col < page.cols.length) return true;
    pushPage();
    if (pages.length >= 2) return false;
    page = { side: 'back', cols: colsFor(backCols) };
    col = 0;
    return true;
  };
  for (const line of lines) {
    if (page.cols[col].lines.length >= page.cols[col].maxLines) {
      if (!nextSlot()) {
        pages[pages.length - 1] = page;
        return { pages, overflow: true };
      }
    }
    page.cols[col].lines.push(line);
  }
  pushPage();
  return { pages, overflow: false };
}
