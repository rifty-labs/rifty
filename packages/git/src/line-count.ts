import { diffLines } from './diff-lines.ts';

/** git's binary heuristic: a NUL byte in the first 8000 bytes ⇒ binary. */
export function isBinary(bytes: Uint8Array): boolean {
  const n = Math.min(bytes.length, 8000);
  for (let i = 0; i < n; i++) if (bytes[i] === 0) return true;
  return false;
}

/** Lines of each side (their `\n` included: git tells a last line without one apart). */
function lines(bytes: Uint8Array): string[] {
  // One character a byte, whatever the encoding.
  return new TextDecoder('latin1').decode(bytes).match(/[^\n]*\n|[^\n]+$/g) ?? [];
}

/** How many lines `git diff` adds and deletes: `--stat` and a commit's summary say no other. */
export function countLines(
  before: Uint8Array,
  after: Uint8Array,
): { added: number; deleted: number } {
  const [a, b] = [lines(before), lines(after)];
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let [endA, endB] = [a.length, b.length];
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  // Mostly the lines between the equal ends are all new, and there is nothing to search. Else the
  // ends take part: git weighs a line by how often the whole file has it.
  const gone = new Set(a.slice(start, endA));
  if (!b.slice(start, endB).some((line) => gone.has(line)))
    return { added: endB - start, deleted: endA - start };
  let [added, deleted] = [0, 0];
  for (const change of diffLines(a, b, 'most')) {
    added += change.after;
    deleted += change.before;
  }
  return { added, deleted };
}
