import { lineSegments } from './cell-width.ts';

const whitespace = /^\s+$/u;
const word = /^[\p{L}\p{M}\p{N}_]+$/u;

export function wordBoundary(
  line: string,
  cursor: number,
  direction: 'left' | 'right',
  action: 'move' | 'kill',
): number {
  const segments = lineSegments(line);
  const left = direction === 'left';
  const step = left ? -1 : 1;
  // As with previousSegment/nextSegment, a grapheme containing the cursor belongs to the right.
  let index = left
    ? segments.findLastIndex((segment) => segment.end <= cursor)
    : segments.findIndex((segment) => segment.end > cursor);
  let segment = segments[index];
  let offset = cursor;
  while (segment && whitespace.test(segment.text)) {
    offset = left ? segment.start : segment.end;
    index += step;
    segment = segments[index];
  }
  if (!segment) {
    // Inside the first grapheme, moving left goes home but killing left removes nothing.
    return action === 'move' && left ? 0 : offset;
  }

  // Kills and moves starting on punctuation consume the whole non-whitespace run.
  const wordOnly = action === 'move' && word.test(segment.text);
  while (segment && (wordOnly ? word.test(segment.text) : !whitespace.test(segment.text))) {
    offset = left ? segment.start : segment.end;
    index += step;
    segment = segments[index];
  }
  return offset;
}
