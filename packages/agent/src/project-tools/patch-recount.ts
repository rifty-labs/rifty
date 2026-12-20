/**
 * The second reading of a patch main's reader rejects as malformed (ADR-0582 §3, #683): counts
 * ignored, a closed grammar — an optional fence around the whole patch, file headers (a `diff --git`
 * header ends at its pair), `@@` headers with numbers, bodies (space, `-`, `+`, `\ `, empty) up to
 * the next `@@` (never right after an empty line), file header, `diff --git`, or the end; trailing
 * blank lines are no body. Any other line: no reading. Its output is the patch with each header's counts set to its body, for main's
 * reader to read as this grammar did. Pure text.
 */

const HUNK = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;
/** No body: empty, or whitespace led by a tab (a space-led line is context, as in git). */
const BLANK = /^(?:\t[ \t]*)?\r?$/;
const GIT_HEADER =
  /^(?:index |(?:dis)?similarity index |copy (?:from|to) |(?:old|new) mode |new file mode |deleted file mode |rename (?:from|old|to|new) )/;

/** A line that also reads as a line of the file before it: its hunk's body goes on through it. */
export interface TwoWay {
  /** Its index in the patch's lines (`patch.split('\n')`). */
  readonly at: number;
  readonly line: string;
  /** Index of its hunk's file diff, in patch order. */
  readonly file: number;
  /** The hunk it follows, as written. */
  readonly hunk: string;
  /** The file line that reading must match first: absent from the file, it cannot fit. */
  readonly old: string;
}

export interface Recounted {
  /** The patch as main reads it: fence and trailing blank lines dropped, counts set. */
  readonly text: string;
  /** Each hunk's header as written, in patch order. */
  readonly headers: readonly string[];
  readonly twoWays: readonly TwoWay[];
}

const fenceOf = (line: string) => /^(?:`{3,}(?=[^`]*$)|~{3,})/.exec(line.replace(/\r$/, ''))?.[0];

/**
 * The second reading of `patch`, or undefined. `through`: the `at` of one `TwoWay` read the other
 * way — a `--- x`/`+++ y` pair as a deleted and an added line, the trailing blank lines, an `@@` or
 * a `\ ` line as context.
 */
export function recount(patch: string, through?: number): Recounted | undefined {
  const lines = patch.split('\n');
  let end = patch.endsWith('\n') ? lines.length - 1 : lines.length;
  let first = 0;
  while (first < end && BLANK.test(lines[first] ?? '')) first++;
  // The trailing blank run, up to `end`: no body, or (`through`) the last hunk's context.
  let last = end;
  while (last > first && BLANK.test(lines[last - 1] ?? '')) last--;
  if (first === last) return undefined;
  const open = fenceOf(lines[first] ?? '');
  if (open) {
    const close = fenceOf(lines[last - 1] ?? '');
    if (last - 1 === first || !close || close[0] !== open[0] || close.length < open.length)
      return undefined;
    if (!/^[`~]+[ \t]*\r?$/.test(lines[last - 1] ?? '')) return undefined;
    first++;
    end = last - 1;
    last = end;
    while (first < end && BLANK.test(lines[first] ?? '')) first++;
    while (last > first && BLANK.test(lines[last - 1] ?? '')) last--;
  }

  const out: string[] = [];
  const headers: string[] = [];
  const twoWays: TwoWay[] = [];
  let file = -1;
  let state: 'top' | 'git' | 'hunks' | 'body' = 'top';
  let hunk: { out: number; header: string; old: number; fresh: number } | undefined;
  const take = (line: string) => {
    if (!hunk) return;
    out.push(line);
    if (line === '' || line.startsWith(' ')) {
      hunk.old++;
      hunk.fresh++;
    } else if (line.startsWith('-')) hunk.old++;
    else if (line.startsWith('+')) hunk.fresh++;
  };
  /**
   * Ends the open hunk: false for one with no body line, or whose header counts no old line over a
   * body with some, or some over none — its number reads two ways (after it, or from it).
   */
  const close = () => {
    if (!hunk) return true;
    const written = HUNK.exec(hunk.header)?.[2];
    if (hunk.old + hunk.fresh === 0 || (written === '0') !== (hunk.old === 0)) return false;
    out[hunk.out] = counted(hunk.header, hunk.old, hunk.fresh);
    hunk = undefined;
    return true;
  };
  const pairAt = (i: number) =>
    i + 1 < last && (lines[i] ?? '').startsWith('--- ') && (lines[i + 1] ?? '').startsWith('+++ ');
  for (let i = first; i < last; ) {
    const line = lines[i] ?? '';
    if (state === 'body' && hunk) {
      if (i === through) {
        // The other reading: body.
        if (pairAt(i)) {
          take(line);
          take(lines[i + 1] ?? '');
          i += 2;
        } else {
          take(` ${line}`);
          i += 1;
        }
        continue;
      }
      const way = (old: string) => {
        if (hunk) twoWays.push({ at: i, line, file, hunk: hunk.header, old });
      };
      if (HUNK.test(line)) {
        // After an empty line it may be a hunk whose file header was dropped (main's rule 1).
        if (lines[i - 1] === '') return undefined;
        way(line);
        if (!close()) return undefined;
        state = 'hunks';
        continue;
      }
      if (pairAt(i)) {
        // A file header, or a deleted and an added line: main's reader wants an `@@` after it.
        if (!HUNK.test(lines[i + 2] ?? '') || i + 2 >= last) return undefined;
        way(line.slice(1));
        if (!close()) return undefined;
        state = 'top';
        continue;
      }
      if (line.startsWith('diff --git ')) {
        if (!close()) return undefined;
        state = 'top';
        continue;
      }
      if (line.startsWith('+++ ')) return undefined;
      if (/^\\ /.test(line)) {
        if (hunk.old + hunk.fresh === 0) return undefined;
        way(line);
        out.push(line);
        i += 1;
        continue;
      }
      if (line === '' || /^[ +-]/.test(line)) {
        take(line);
        i += 1;
        continue;
      }
      return undefined;
    }
    if (state === 'hunks') {
      if (!HUNK.test(line)) return undefined;
      headers.push(line);
      hunk = { out: out.length, header: line, old: 0, fresh: 0 };
      out.push(line);
      state = 'body';
      i += 1;
      continue;
    }
    if (pairAt(i)) {
      out.push(line, lines[i + 1] ?? '');
      file += 1;
      state = 'hunks';
      i += 2;
      continue;
    }
    if (state === 'top' && line.startsWith('diff --git ')) state = 'git';
    else if (!(state === 'git' && GIT_HEADER.test(line))) return undefined;
    out.push(line);
    i += 1;
  }
  if (state !== 'body') return undefined;
  // Under a header counting no old line the run cannot be context: its lines would follow the
  // insertion point, the line after its number — where it lands without them.
  if (last < end && hunk && HUNK.exec(hunk.header)?.[2] !== '0') {
    const run = lines[last] ?? '';
    if (through === last) for (let i = last; i < end; i++) take(` ${lines[i] ?? ''}`);
    else twoWays.push({ at: last, line: run, file, hunk: hunk.header, old: run });
  }
  if (!close()) return undefined;
  return { text: `${out.join('\n')}\n`, headers, twoWays };
}

/** `header` with the body's counts. */
function counted(header: string, old: number, fresh: number): string {
  const match = HUNK.exec(header);
  if (!match) throw new Error('unreachable: a hunk without a header');
  return `@@ -${match[1]},${old} +${match[3]},${fresh} @@${header.slice(match[0].length)}`;
}
