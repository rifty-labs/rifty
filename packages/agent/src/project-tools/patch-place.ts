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

/** `placed`: each hunk's line in `content` (where it went). */
export function applyHunks(
  content: string,
  filePatch: FilePatch,
  path: string,
  placed: number[] = [],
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
      placed.push(at - moved);
      touchesEnd ||= at === lineCount;
      lines = [...lines.slice(0, at), ...hunk.newLines, ...lines.slice(at)];
      searchFrom = at + hunk.newLines.length;
      offset = at - hunk.oldStart + hunk.newLines.length;
      continue;
    }
    const at = locateHunk(lines, hunk, searchFrom, path, offset);
    placed.push(at - moved);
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
 * line, read as a deletion, is a line of the file; empty separators that, read as empty context
 * (each count up to all of them), give another file — else the patch says two things.
 */
export function oneReading(
  current: string,
  file: ReadFile,
  path: string,
  content: string,
  placed: readonly number[],
): void {
  const lines = current.split('\n');
  for (const hunk of file.hunks)
    if (hunk.pair && lines.includes(hunk.pair[0].slice(1)))
      throw new ProjectToolError(
        'patch-hunk-ambiguous',
        `hunk ${hunk.header} is followed by "${hunk.pair[0]}" / "${hunk.pair[1]}", which may be a deleted and an added line of ${path} — ambiguous`,
        { path, hunk: hunk.header },
      );
  const counted = file.hunks.filter((hunk) => hunk.blanks.length > 0 && hunk.oldLines.length > 0);
  // k empty context lines match only where the file has k empty lines in a row (the text after its
  // final newline counts: a hunk's last old line may match it).
  let run = 0;
  let longest = 0;
  for (const line of lines) {
    run = EMPTY.test(line) ? run + 1 : 0;
    longest = Math.max(longest, run);
  }
  const most = Math.min(longest, Math.max(0, ...counted.map((hunk) => hunk.blanks.length)));
  // Up to `same` of them, every hunk still matches where it went: the same file, unread. A hunk
  // that `moves` (its blanks do not all match there) is placed by its text past that.
  let same = most;
  const moves = file.hunks.map((hunk, i) => {
    if (hunk.oldLines.length === 0) return false;
    const end = (placed[i] ?? 0) + hunk.oldLines.length;
    const room = (placed[i + 1] ?? lines.length) - end;
    let fit = 0;
    while (fit < hunk.blanks.length && fit < room && lines[end + fit] === hunk.blanks[fit])
      fit += 1;
    if (fit < hunk.blanks.length) same = Math.min(same, fit);
    return fit < hunk.blanks.length;
  });
  for (let k = same + 1; k <= most; k += 1) {
    const hunks = file.hunks.map((hunk) => {
      const blanks = hunk.oldLines.length ? hunk.blanks.slice(0, k) : [];
      return {
        ...hunk,
        oldLines: [...hunk.oldLines, ...blanks],
        newLines: [...hunk.newLines, ...blanks],
      };
    });
    let other: string;
    try {
      other = applyHunks(current, { ...file, hunks }, path);
    } catch (error) {
      if (!(error instanceof ProjectToolError)) throw error;
      // No match for a hunk no earlier one can move: more blank lines match nowhere either.
      const at = file.hunks.findLastIndex((hunk) => hunk.header === error.hunk);
      if (error.code === 'patch-hunk-mismatch' && at >= 0 && !moves.slice(0, at).includes(true))
        break;
      continue;
    }
    const hunk = counted[0]?.header;
    if (other !== content)
      throw new ProjectToolError(
        'patch-hunk-ambiguous',
        `hunk ${hunk} lands elsewhere in ${path} if the blank line after it is context — ambiguous`,
        { path, hunk },
      );
  }
}
