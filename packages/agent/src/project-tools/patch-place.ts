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
  const total = lines.length;
  for (const hunk of filePatch.hunks) {
    const lineCount = lines.length - (lines.at(-1) === '' ? 1 : 0);
    const moved = lines.length - total;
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

/** Where `pattern` starts in `lines` at or after `from` (KMP: linear). */
function occurrences(lines: readonly string[], from: number, pattern: readonly string[]): number[] {
  const fail = [0];
  for (let i = 1, k = 0; i < pattern.length; i += 1) {
    while (k > 0 && pattern[i] !== pattern[k]) k = fail[k - 1] ?? 0;
    if (pattern[i] === pattern[k]) k += 1;
    fail[i] = k;
  }
  const found: number[] = [];
  for (let i = from, k = 0; i < lines.length; i += 1) {
    while (k > 0 && lines[i] !== pattern[k]) k = fail[k - 1] ?? 0;
    if (lines[i] === pattern[k]) k += 1;
    if (k === pattern.length) {
      found.push(i - k + 1);
      k = fail[k - 1] ?? 0;
    }
  }
  return found;
}

/** For each line of `lines`, how many of `seq` match from it on (Z-function: linear). */
function prefixRuns(lines: readonly string[], seq: readonly string[]): number[] {
  // `\n` is in no line: the separator ends every match at `seq`'s end.
  const text = [...seq, '\n', ...lines];
  const z = Array<number>(text.length).fill(0);
  for (let i = 1, left = 0, right = 0; i < text.length; i += 1) {
    let k = i < right ? Math.min(right - i, z[i - left] ?? 0) : 0;
    while (i + k < text.length && text[k] === text[i + k]) k += 1;
    z[i] = k;
    if (i + k > right) [left, right] = [i, i + k];
  }
  return [...z.slice(seq.length + 1), 0];
}

/**
 * Lines that end a hunk's run but could belong to it (#683) must not: read as body — a file
 * header `--- x`/`+++ y` as a deleted `-- x` (after its empty separators as context), each count
 * of its empty separators as context, one hunk at a time — the hunk must not match elsewhere, or
 * that reading must fail; else the patch says two things. With k empty lines a hunk matches where
 * its old text does followed by them: it stays home up to the count home has, past it it moves if
 * exactly one other place has more than every other — then the whole reading is tried.
 */
export function oneReading(
  current: string,
  file: ReadFile,
  path: string,
  content: string,
  placed: readonly Placed[],
): void {
  const lines = current.split('\n');
  for (const [i, hunk] of file.hunks.entries()) {
    const { oldLines, blanks, pair } = hunk;
    if (oldLines.length === 0 || (blanks.length === 0 && !pair)) continue;
    const { at: home, from } = placed[i] ?? { at: 0, from: 0 };
    const matches = occurrences(lines, from, oldLines);
    if (pair) {
      const deleted = [...blanks, pair[0].slice(1)];
      const runs = prefixRuns(lines, deleted);
      if (matches.some((at) => runs[at + oldLines.length] === deleted.length))
        throw new ProjectToolError(
          'patch-hunk-ambiguous',
          `hunk ${hunk.header} is followed by "${pair[0]}" / "${pair[1]}", which may be a deleted and an added line of ${path} — ambiguous`,
          { path, hunk: hunk.header },
        );
    }
    if (blanks.length === 0) continue;
    const runs = prefixRuns(lines, blanks);
    const count = (at: number) => runs[at + oldLines.length] ?? 0;
    let [first, second] = [0, 0];
    for (const at of matches) {
      if (at === home) continue;
      const k = count(at);
      if (k > first) [first, second] = [k, first];
      else if (k > second) second = k;
    }
    // Empty separators end a file's hunks (between hunks the counts take them or the `@@` is an
    // orphan): this hunk is its file's last. Past `lo` it moves to the one place left, the same
    // for every count up to `first`: one reading.
    const lo = Math.max(count(home), second);
    if (first > lo) {
      const k = lo + 1;
      const hunks = file.hunks.map((other) =>
        other === hunk
          ? {
              ...other,
              oldLines: [...oldLines, ...blanks.slice(0, k)],
              newLines: [...other.newLines, ...blanks.slice(0, k)],
            }
          : other,
      );
      let result = content;
      try {
        result = applyHunks(current, { ...file, hunks }, path);
      } catch (error) {
        if (!(error instanceof ProjectToolError)) throw error;
      }
      if (result !== content)
        throw new ProjectToolError(
          'patch-hunk-ambiguous',
          `hunk ${hunk.header} lands elsewhere in ${path} if the blank line after it is context — ambiguous`,
          { path, hunk: hunk.header },
        );
    }
  }
}
