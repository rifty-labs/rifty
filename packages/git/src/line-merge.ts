/** Three versions of a file made one, line by line, as `git merge` leaves it on the disk. */
import { diffLines } from './diff-lines.ts';

export interface MergeLabels {
  readonly ours: string;
  readonly theirs: string;
}

/** A file cut into lines, ends included; the text has a character for each byte. */
interface Lines {
  readonly bytes: Uint8Array;
  readonly text: readonly string[];
  /** Where each line starts, and the end of the last one. */
  readonly starts: readonly number[];
}

/** Lines of ours and the lines of theirs in the same place. */
interface Place {
  readonly ours: number;
  readonly oursEnd: number;
  readonly theirs: number;
  readonly theirsEnd: number;
}
interface Piece extends Place {
  /** Ours stands, theirs is taken, or neither. */
  readonly kind: 'ours' | 'theirs' | 'dispute';
}

/** Disputes with no more lines between are one. */
const CLOSE = 3;

export const isBinary = (bytes: Uint8Array): boolean => bytes.subarray(0, 8000).includes(0);

export function mergeLines(
  base: Uint8Array,
  ours: Uint8Array,
  theirs: Uint8Array,
  labels: MergeLabels,
): { clean: boolean; bytes: Uint8Array } {
  const [old, one, two] = [linesOf(base), linesOf(ours), linesOf(theirs)];
  const pieces = joinClose(
    compare(old, one, two).flatMap((piece) =>
      piece.kind === 'dispute' ? narrow(piece, one, two) : piece,
    ),
  );

  const parts: Uint8Array[] = [];
  const put = (from: Lines, start: number, end: number): void => {
    if (start < end) parts.push(from.bytes.subarray(from.starts[start], from.starts[end]));
  };
  const mark = (text: string, end: string): void => {
    const last = parts.at(-1)?.at(-1) ?? 10;
    parts.push(new TextEncoder().encode(`${last === 10 ? '' : end}${text}${end}`));
  };
  let written = 0;
  for (const piece of pieces) {
    if (piece.kind === 'ours') continue;
    put(one, written, piece.ours);
    written = piece.oursEnd;
    if (piece.kind === 'dispute') {
      const crlf =
        endsInCrlf(one, piece.ours) !== false &&
        endsInCrlf(two, piece.theirs) !== false &&
        endsInCrlf(old, 0) === true;
      const end = crlf ? '\r\n' : '\n';
      mark(`<<<<<<< ${labels.ours}`, end);
      put(one, piece.ours, piece.oursEnd);
      mark('=======', end);
      put(two, piece.theirs, piece.theirsEnd);
      mark(`>>>>>>> ${labels.theirs}`, end);
    } else {
      put(two, piece.theirs, piece.theirsEnd);
    }
  }
  put(one, written, one.text.length);
  return { clean: pieces.every(({ kind }) => kind !== 'dispute'), bytes: joined(parts) };
}

function linesOf(bytes: Uint8Array): Lines {
  // Every byte is a character of its own in this one; which one is no matter.
  const whole = new TextDecoder('latin1').decode(bytes);
  const text: string[] = [];
  const starts = [0];
  for (let start = 0; start < bytes.length; ) {
    const end = bytes.indexOf(10, start) + 1 || bytes.length;
    text.push(whole.slice(start, end));
    starts.push(end);
    start = end;
  }
  return { bytes, text, starts };
}

/** What each side changed, in order; changes of both without an unchanged line between are one piece. */
function compare(base: Lines, ours: Lines, theirs: Lines): Piece[] {
  const [mine, others] = [
    diffLines(base.text, ours.text, 'rare'),
    diffLines(base.text, theirs.text, 'rare'),
  ];
  const pieces: Piece[] = [];
  // How much further down than in the base a line is.
  let [mineShift, othersShift] = [0, 0];
  for (let i = 0, j = 0; i < mine.length || j < others.length; ) {
    const [a, b] = [mine[i], others[j]];
    const start = Math.min(a?.at ?? Number.POSITIVE_INFINITY, b?.at ?? Number.POSITIVE_INFINITY);
    const top = { ours: start + mineShift, theirs: start + othersShift };
    const [mineBefore, othersBefore] = [i, j];
    let end = start;
    for (;;) {
      const [one, two] = [mine[i], others[j]];
      if (one && one.at <= end) {
        i++;
        end = Math.max(end, one.at + one.before);
        mineShift += one.after - one.before;
      } else if (two && two.at <= end) {
        j++;
        end = Math.max(end, two.at + two.before);
        othersShift += two.after - two.before;
      } else break;
    }
    const place = { ...top, oursEnd: end + mineShift, theirsEnd: end + othersShift };
    const agreed =
      a?.at === b?.at &&
      a?.before === b?.before &&
      i - mineBefore === 1 &&
      j - othersBefore === 1 &&
      sameLines(place, ours, theirs);
    if (agreed) continue;
    const kind = i === mineBefore ? 'theirs' : j === othersBefore ? 'ours' : 'dispute';
    pieces.push({ ...place, kind });
  }
  return pieces;
}

const sameLines = (place: Place, ours: Lines, theirs: Lines): boolean =>
  place.oursEnd - place.ours === place.theirsEnd - place.theirs &&
  ours.text
    .slice(place.ours, place.oursEnd)
    .every((line, k) => line === theirs.text[place.theirs + k]);

/** A dispute without the lines both sides have. */
function narrow(dispute: Piece, ours: Lines, theirs: Lines): Piece[] {
  const { ours: at, oursEnd, theirs: to, theirsEnd } = dispute;
  if (at === oursEnd || to === theirsEnd) return [dispute];
  const changes = diffLines(ours.text.slice(at, oursEnd), theirs.text.slice(to, theirsEnd), 'rare');
  if (changes.length === 0) return [{ ...dispute, kind: 'ours' }];
  return changes.map((change) => ({
    ours: at + change.at,
    oursEnd: at + change.at + change.before,
    theirs: to + change.to,
    theirsEnd: to + change.to + change.after,
    kind: 'dispute',
  }));
}

function joinClose(pieces: readonly Piece[]): Piece[] {
  const made: Piece[] = [];
  for (const piece of pieces) {
    const last = made.at(-1);
    const close =
      last?.kind === 'dispute' && piece.kind === 'dispute' && piece.ours - last.oursEnd <= CLOSE;
    if (close) {
      made[made.length - 1] = { ...last, oursEnd: piece.oursEnd, theirsEnd: piece.theirsEnd };
    } else made.push(piece);
  }
  return made;
}

/** Whether the line before `at`, or the first one, ends in CRLF; undefined where no line has an end. */
function endsInCrlf({ bytes, starts }: Lines, at: number): boolean | undefined {
  const ended = (line: number): boolean => bytes[(starts[line + 1] ?? 0) - 1] === 10;
  let line = Math.max(at - 1, 0);
  if (!ended(line)) line--;
  return line < 0 ? undefined : bytes[(starts[line + 1] as number) - 2] === 13;
}

function joined(parts: readonly Uint8Array[]): Uint8Array {
  const all = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    all.set(part, at);
    at += part.length;
  }
  return all;
}
