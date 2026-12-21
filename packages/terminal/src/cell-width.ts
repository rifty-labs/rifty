/** Terminal cell widths of editor text: grapheme segments (combining marks, ZWJ, wide CJK/emoji). */

export interface LineSegment {
  readonly start: number;
  readonly end: number;
  readonly text: string;
  readonly cells: number;
}

function codePointSize(value: string, offset: number): number {
  const code = value.codePointAt(offset);
  return code != null && code > 0xffff ? 2 : 1;
}

function isCombiningMark(code: number): boolean {
  return (
    (code >= 0x0300 && code <= 0x036f) ||
    (code >= 0x1ab0 && code <= 0x1aff) ||
    (code >= 0x1dc0 && code <= 0x1dff) ||
    (code >= 0x20d0 && code <= 0x20ff) ||
    (code >= 0xfe20 && code <= 0xfe2f)
  );
}

function isVariationSelector(code: number): boolean {
  return (code >= 0xfe00 && code <= 0xfe0f) || (code >= 0xe0100 && code <= 0xe01ef);
}

function isWideCodePoint(code: number): boolean {
  return (
    code >= 0x1100 &&
    (code <= 0x115f ||
      code === 0x2329 ||
      code === 0x232a ||
      (code >= 0x2e80 && code <= 0xa4cf && code !== 0x303f) ||
      (code >= 0xac00 && code <= 0xd7a3) ||
      (code >= 0xf900 && code <= 0xfaff) ||
      (code >= 0xfe10 && code <= 0xfe19) ||
      (code >= 0xfe30 && code <= 0xfe6f) ||
      (code >= 0xff00 && code <= 0xff60) ||
      (code >= 0xffe0 && code <= 0xffe6) ||
      (code >= 0x1f000 && code <= 0x1faff) ||
      (code >= 0x20000 && code <= 0x3fffd))
  );
}

function segmentCellWidth(text: string): number {
  let cells = 0;
  for (let i = 0; i < text.length; i += codePointSize(text, i)) {
    const code = text.codePointAt(i) ?? 0;
    if (code === 0x200d || isCombiningMark(code) || isVariationSelector(code)) continue;
    if (code === 0x09 || code === 0x0a) {
      cells += 1;
      continue;
    }
    cells += isWideCodePoint(code) ? 2 : 1;
  }
  return Math.max(cells, text.length > 0 ? 1 : 0);
}

export function lineSegments(value: string): LineSegment[] {
  const segments: LineSegment[] = [];
  for (let i = 0; i < value.length; ) {
    const start = i;
    i += codePointSize(value, i);
    while (i < value.length) {
      const code = value.codePointAt(i) ?? 0;
      if (isCombiningMark(code) || isVariationSelector(code)) {
        i += codePointSize(value, i);
        continue;
      }
      if (code === 0x200d && i + codePointSize(value, i) < value.length) {
        i += codePointSize(value, i);
        i += codePointSize(value, i);
        continue;
      }
      break;
    }
    const text = value.slice(start, i);
    segments.push({ start, end: i, text, cells: segmentCellWidth(text) });
  }
  return segments;
}

export function previousSegment(value: string, offset: number): LineSegment | null {
  let prev: LineSegment | null = null;
  for (const segment of lineSegments(value)) {
    if (segment.end > offset) break;
    prev = segment;
  }
  return prev;
}

export function nextSegment(value: string, offset: number): LineSegment | null {
  for (const segment of lineSegments(value)) {
    if (segment.end <= offset) continue;
    return segment;
  }
  return null;
}

export function cellWidth(value: string): number {
  return lineSegments(value).reduce((sum, segment) => sum + segment.cells, 0);
}
