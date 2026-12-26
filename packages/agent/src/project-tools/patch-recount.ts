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
  /**
   * `through`: read the other way, as context, by `recount(patch, at)`. `tail`: a file's trailing
   * blank run, read as context by `recount(patch, undefined, true)` for every file at once. `none`:
   * the other reading is not planned (a run of several lines; a `---`/`+++` pair or `diff --git`
   * line, whose readings differ in files) — ambiguous whenever the file holds `old`.
   */
  readonly other: 'through' | 'tail' | 'none';
}

export interface Recounted {
  /** The patch as main reads it: fence and trailing blank lines dropped, counts set. */
  readonly text: string;
  /** Each hunk's header as written, in patch order. */
  readonly headers: readonly string[];
  readonly twoWays: readonly TwoWay[];
}

const fenceOf = (line: string) => /^(?:`{3,}(?=[^`]*$)|~{3,})/.exec(line.replace(/\r$/, ''))?.[0];
const countsNoOld = (header: string) => Number(HUNK.exec(header)?.[2] ?? 1) === 0;

/**
 * The second reading of `patch`, or undefined. `through`: the `at` of one `through` `TwoWay` read
 * the other way — an `@@`, `\ `, `-` or `+` line as context. `tails`: every file's trailing blank
 * run as its last hunk's context.
 */
export function recount(patch: string, through?: number, tails = false): Recounted | undefined {
  const lines = patch.split('\n');
  let end = patch.endsWith('\n') ? lines.length - 1 : lines.length;
  let first = 0;
  while (first < end && BLANK.test(lines[first] ?? '')) first++;
  let last = end;
  while (last > first && BLANK.test(lines[last - 1] ?? '')) last--;
  if (first === last) return undefined;
  const open = fenceOf(lines[first] ?? '');
  // The closing fence: also a fence line of the last hunk's file that lost its space, the patch's
  // own closing fence missing (`through`: read as that context).
  let fence: number | undefined;
  if (open) {
    const close = fenceOf(lines[last - 1] ?? '');
    if (last - 1 === first || !close || close[0] !== open[0] || close.length < open.length)
      return undefined;
    if (!/^(?:`+|~+)[ \t]*\r?$/.test(lines[last - 1] ?? '')) return undefined;
    first++;
    if (through !== last - 1) fence = last - 1;
    end = through === last - 1 ? last : last - 1;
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
    if (hunk.old + hunk.fresh === 0 || countsNoOld(hunk.header) !== (hunk.old === 0)) return false;
    out[hunk.out] = counted(hunk.header, hunk.old, hunk.fresh);
    hunk = undefined;
    return true;
  };
  /**
   * A file's trailing blank run `[from, to)`: no body, or (`tails`) context. Under a header counting
   * no old line it is no body: as context its number would read two ways (`close`).
   */
  const tail = (from: number, to: number) => {
    if (!hunk || from === to || countsNoOld(hunk.header)) return;
    const line = lines[from] ?? '';
    const other = to - from > 1 ? 'none' : 'tail';
    twoWays.push({ at: from, line, file, hunk: hunk.header, old: line, other });
    if (tails && other === 'tail') take(` ${line}`);
  };
  const pairAt = (i: number) =>
    i + 1 < last && (lines[i] ?? '').startsWith('--- ') && (lines[i + 1] ?? '').startsWith('+++ ');
  for (let i = first; i < last; ) {
    const line = lines[i] ?? '';
    if (state === 'body' && hunk) {
      if (i === through) {
        // The other reading: context.
        take(` ${line}`);
        i += 1;
        continue;
      }
      const way = (old: string, other: TwoWay['other'] = 'through') => {
        if (hunk) twoWays.push({ at: i, line, file, hunk: hunk.header, old, other });
      };
      if (BLANK.test(line)) {
        // A blank run: a file's tail before its next header, else empty context (an empty line
        // only; never right before an `@@` — a dropped file header may stand there, rule 1).
        let j = i;
        while (j < last && BLANK.test(lines[j] ?? '')) j++;
        const next = lines[j] ?? '';
        if (pairAt(j) || next.startsWith('diff --git ')) {
          tail(i, j);
          i = j;
          continue;
        }
        if (HUNK.test(next)) return undefined;
        for (; i < j; i++) {
          if (lines[i] !== '') return undefined;
          take('');
        }
        continue;
      }
      if (HUNK.test(line)) {
        way(line);
        if (!close()) return undefined;
        state = 'hunks';
        continue;
      }
      if (pairAt(i)) {
        // A file header, or a deleted and an added line: main's reader wants an `@@` after it. Or
        // lines of the file that lost their space (a diff in a doc). The readings differ in files.
        if (!HUNK.test(lines[i + 2] ?? '') || i + 2 >= last) return undefined;
        way(line.slice(1), 'none');
        way(line, 'none');
        if (!close()) return undefined;
        state = 'top';
        continue;
      }
      if (line.startsWith('diff --git ')) {
        way(line, 'none');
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
      if (/^[ +-]/.test(line)) {
        // An edit that is also a line of the file: context that lost its space.
        if (!line.startsWith(' ')) way(line);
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
  if (fence !== undefined && hunk) {
    const line = lines[fence] ?? '';
    twoWays.push({ at: fence, line, file, hunk: hunk.header, old: line, other: 'through' });
  }
  tail(last, end);
  if (!close()) return undefined;
  return { text: `${out.join('\n')}\n`, headers, twoWays };
}

/** `header` with the body's counts. */
function counted(header: string, old: number, fresh: number): string {
  const match = HUNK.exec(header);
  if (!match) throw new Error('unreachable: a hunk without a header');
  return `@@ -${match[1]},${old} +${match[3]},${fresh} @@${header.slice(match[0].length)}`;
}
