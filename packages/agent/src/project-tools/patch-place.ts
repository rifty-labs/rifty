import { ProjectToolError } from './files.ts';

// Where a read patch's hunks land in a file (`applyHunks`), and the check that lines ending a
// hunk's run could not land it elsewhere (`oneReading`, #683). Pure; `patch.ts` reads the patch.

export interface PatchHunk {
  /** The `@@ -a,b +c,d @@` header, verbatim — named in every rejection. */
  readonly header: string;
  readonly oldStart: number;
  /** Context + deleted lines — must match the file exactly. */
  readonly oldLines: readonly string[];
  /** Context + added lines — what the matched span becomes. */
  readonly newLines: readonly string[];
}

export interface FilePatch {
  /** null = file creation (`--- /dev/null`). */
  readonly oldPath: string | null;
  /** null = file deletion (`+++ /dev/null`). */
  readonly newPath: string | null;
  readonly hunks: readonly PatchHunk[];
  /** `\ No newline at end of file` on the NEW side — output drops the final newline. */
  readonly newNoTrailingNewline: boolean;
}

/**
 * A hunk as read: `blanks` — its separators that are empty lines (each could be empty context);
 * `pair` — the file header that ended its run (`--- x`/`+++ y` could be a deleted `-- x` and an
 * added `++ y`).
 */
export interface ReadHunk extends PatchHunk {
  readonly blanks: readonly string[];
  readonly pair?: readonly [string, string];
}

export type ReadFile = Omit<FilePatch, 'hunks'> & { readonly hunks: readonly ReadHunk[] };

/** An empty line (`\r` in a CRLF patch): a separator, or empty context that lost its space. */
export const EMPTY = /^\r?$/;

function sliceMatches(lines: readonly string[], at: number, expected: readonly string[]): boolean {
  if (at < 0 || at + expected.length > lines.length) return false;
  for (let k = 0; k < expected.length; k += 1) {
    if (lines[at + k] !== expected[k]) return false;
  }
  return true;
}

function locateHunk(
  lines: readonly string[],
  hunk: PatchHunk,
  minIndex: number,
  path: string,
  offset = 0,
): number {
  // Exact position first (header line numbers), then a UNIQUE exact-text match
  // anywhere at/after the previous hunk — offset drift ok, fuzz never.
  const headerAt = hunk.oldStart - 1 + offset;
  if (headerAt >= minIndex && sliceMatches(lines, headerAt, hunk.oldLines)) return headerAt;
  const matches: number[] = [];
  for (let at = minIndex; at + hunk.oldLines.length <= lines.length; at += 1) {
    if (sliceMatches(lines, at, hunk.oldLines)) matches.push(at);
  }
  if (matches.length === 1) return matches[0] ?? 0;
  if (matches.length === 0) {
    throw new ProjectToolError(
      'patch-hunk-mismatch',
      `hunk ${hunk.header} does not match the current content of ${path}`,
      { path, hunk: hunk.header },
    );
  }
  throw new ProjectToolError(
    'patch-hunk-ambiguous',
    `hunk ${hunk.header} matches ${matches.length} positions in ${path} — ambiguous`,
    { path, hunk: hunk.header },
  );
}

/** Where a hunk went in the file: its first line, and where its search began. */
export interface Placed {
  readonly at: number;
  readonly from: number;
}

/** `placed`: each hunk's place in `content`. */
export function applyHunks(
  content: string,
  filePatch: FilePatch,
  path: string,
  placed: Placed[] = [],
): string {
  let lines = content.split('\n');
  let searchFrom = 0;
  let offset = 0;
  let touchesEnd = false;
  for (const hunk of filePatch.hunks) {
    const lineCount = lines.length - (lines.at(-1) === '' ? 1 : 0);
    const moved = lines.length - content.split('\n').length;
    if (hunk.oldLines.length === 0) {
      // Pure insertion into an empty region: anchor by header position.
      const at = Math.min(Math.max(hunk.oldStart + offset, searchFrom), lineCount);
      placed.push({ at: at - moved, from: searchFrom - moved });
      touchesEnd ||= at === lineCount;
      lines = [...lines.slice(0, at), ...hunk.newLines, ...lines.slice(at)];
      searchFrom = at + hunk.newLines.length;
      offset = at - hunk.oldStart + hunk.newLines.length;
      continue;
    }
    const at = locateHunk(lines, hunk, searchFrom, path, offset);
    placed.push({ at: at - moved, from: searchFrom - moved });
    touchesEnd ||= at + hunk.oldLines.length === lineCount;
    lines = [...lines.slice(0, at), ...hunk.newLines, ...lines.slice(at + hunk.oldLines.length)];
    searchFrom = at + hunk.newLines.length;
    offset = at - (hunk.oldStart - 1) + hunk.newLines.length - hunk.oldLines.length;
  }
  let next = lines.join('\n');
  if (filePatch.newNoTrailingNewline) next = next.replace(/\n$/, '');
  else if (touchesEnd && next && !next.endsWith('\n')) next += '\n';
  return next;
}

/**
 * Lines that end a hunk's run but could belong to it (#683) must not: a file header whose `---`
 * line, read as a deletion, is a line of the file; a hunk's empty separators that, read as empty
 * context (each count up to all of them, one hunk at a time), place it elsewhere — else the patch
 * says two things. With k of them a hunk matches where its old text matches followed by k such
 * lines: it stays home up to the count home has, past it it moves if exactly one other place has
 * more than every other — then the whole reading is tried.
 */
export function oneReading(
  current: string,
  file: ReadFile,
  path: string,
  content: string,
  placed: readonly Placed[],
): void {
  const lines = current.split('\n');
  for (const hunk of file.hunks)
    if (hunk.pair && lines.includes(hunk.pair[0].slice(1)))
      throw new ProjectToolError(
        'patch-hunk-ambiguous',
        `hunk ${hunk.header} is followed by "${hunk.pair[0]}" / "${hunk.pair[1]}", which may be a deleted and an added line of ${path} — ambiguous`,
        { path, hunk: hunk.header },
      );
  for (const [i, hunk] of file.hunks.entries()) {
    const { oldLines, blanks } = hunk;
    if (oldLines.length === 0 || blanks.length === 0) continue;
    const ambiguous = () =>
      new ProjectToolError(
        'patch-hunk-ambiguous',
        `hunk ${hunk.header} lands elsewhere in ${path} if the blank line after it is context — ambiguous`,
        { path, hunk: hunk.header },
      );
    // run[j]: lines from j on equal to the hunk's blank lines, in a row.
    const run = Array<number>(lines.length + 1).fill(0);
    for (let j = lines.length - 1; j >= 0; j -= 1)
      run[j] = lines[j] === blanks[0] ? (run[j + 1] ?? 0) + 1 : 0;
    const same = blanks.findIndex((blank) => blank !== blanks[0]);
    const most = same === -1 ? blanks.length : same;
    const count = (at: number) => Math.min(most, run[at + oldLines.length] ?? 0);
    const { at: home, from } = placed[i] ?? { at: 0, from: 0 };
    let [first, second] = [0, 0];
    for (let at = from; at + oldLines.length <= lines.length; at += 1) {
      if (at === home || !sliceMatches(lines, at, oldLines)) continue;
      const k = count(at);
      if (k > first) [first, second] = [k, first];
      else if (k > second) second = k;
    }
    // The counts that can change the file: past `room` it stays home but reaches the next hunk's
    // lines (that one is placed past them); past `lo` it moves to the one place left. Each such
    // reading must fail; once one fails for want of a match, more empty lines fail too.
    const room = (placed[i + 1]?.at ?? lines.length) - home - oldLines.length;
    const lo = Math.max(count(home), second);
    const counts = [
      ...Array.from({ length: Math.max(0, count(home) - room) }, (_, k) => room + 1 + k),
      ...Array.from({ length: Math.max(0, first - lo) }, (_, k) => lo + 1 + k),
    ];
    for (const k of counts) {
      const hunks = file.hunks.map((other) =>
        other === hunk
          ? {
              ...other,
              oldLines: [...oldLines, ...blanks.slice(0, k)],
              newLines: [...other.newLines, ...blanks.slice(0, k)],
            }
          : other,
      );
      let result: string;
      try {
        result = applyHunks(current, { ...file, hunks }, path);
      } catch (error) {
        if (!(error instanceof ProjectToolError)) throw error;
        if (error.code === 'patch-hunk-mismatch' && k > lo) break;
        continue;
      }
      if (result !== content) throw ambiguous();
    }
  }
}
