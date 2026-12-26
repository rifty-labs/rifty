/**
 * `git diff` of two texts: unified {@link DiffHunk}s with git's default 3 lines of context.
 * Structured data; the printed text is the shell's.
 */
import { type Change, diffLines } from './diff-lines.ts';
import type { DiffHunk } from './types.ts';

const CONTEXT = 3;

/**
 * Split into lines, dropping a single trailing empty segment so a final
 * newline does not synthesise a phantom blank line (`'a\nb\n'` → `['a','b']`).
 * Empty input → no lines.
 */
function splitLines(text: string): string[] {
  if (text === '') return [];
  const parts = text.split('\n');
  if (parts.length > 0 && parts[parts.length - 1] === '') parts.pop();
  return parts;
}

/** Two texts → unified hunks (3-line context). Empty array when identical. */
export function lineDiff(oldText: string, newText: string): DiffHunk[] {
  const before = splitLines(oldText);
  const after = splitLines(newText);
  // Changes with so few lines between that their contexts touch are one hunk.
  const groups: Change[][] = [];
  for (const change of diffLines(before, after, 'most')) {
    const group = groups.at(-1);
    const above = group?.at(-1);
    if (group && above && change.at - (above.at + above.before) <= 2 * CONTEXT) group.push(change);
    else groups.push([change]);
  }
  return groups.map((group) => {
    const first = group[0] as Change;
    const last = group.at(-1) as Change;
    const above = Math.min(CONTEXT, first.at);
    const start = first.at - above;
    const end = Math.min(before.length, last.at + last.before + CONTEXT);
    const lines: string[] = [];
    let [from, newLines] = [start, 0];
    const put = (sign: string, some: readonly string[]): void => {
      for (const line of some) lines.push(sign + line);
      if (sign !== '-') newLines += some.length;
    };
    for (const change of group) {
      put(' ', before.slice(from, change.at));
      from = change.at + change.before;
      put('-', before.slice(change.at, from));
      put('+', after.slice(change.to, change.to + change.after));
    }
    put(' ', before.slice(from, end));
    return {
      oldStart: start + 1,
      oldLines: end - start,
      newStart: first.to - above + 1,
      newLines,
      lines,
    };
  });
}
