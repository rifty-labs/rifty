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

/** How many lines a shortest edit from `before` to `after` adds and deletes. */
export function countLines(
  before: Uint8Array,
  after: Uint8Array,
): { added: number; deleted: number } {
  const [a, b] = [lines(before), lines(after)];
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let end = 0;
  const most = Math.min(a.length, b.length) - start;
  while (end < most && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  const kept = start + end + common(a.slice(start, a.length - end), b.slice(start, b.length - end));
  return { added: b.length - kept, deleted: a.length - kept };
}

/** Length of the longest common subsequence, 32 lines of `a` a step (Hyyrö 2004). */
function common(a: readonly string[], b: readonly string[]): number {
  // Where each line is in `a`: words of 32 lines and the bits in them.
  const places = new Map<string, { word: number; bits: number }[]>();
  a.forEach((line, i) => {
    const words = places.get(line) ?? [];
    places.set(line, words);
    const [word, bit] = [i >>> 5, 1 << (i & 31)];
    const last = words.at(-1);
    if (last?.word === word) last.bits |= bit;
    else words.push({ word, bits: bit });
  });
  const row = new Uint32Array((a.length >>> 5) + 1).fill(0xffffffff);
  // Past `top` every word is still all ones, and a carry leaves it so.
  let top = -1;
  for (const line of b) {
    const words = places.get(line);
    if (words === undefined) continue;
    top = Math.max(top, words.at(-1)?.word ?? -1);
    let carry = 0;
    for (let next = 0, word = words[0]?.word ?? 0; word <= top; word++) {
      const here = words[next]?.word === word ? words[next++] : undefined;
      if (here === undefined && carry === 0) {
        word = (words[next]?.word ?? top + 1) - 1;
        continue;
      }
      const old = row[word] as number;
      const matched = (old & (here?.bits ?? 0)) >>> 0;
      const sum = old + matched + carry;
      carry = sum > 0xffffffff ? 1 : 0;
      row[word] = sum | (old & ~matched);
    }
  }
  let length = 0;
  for (const word of row) for (let zeros = ~word; zeros !== 0; zeros &= zeros - 1) length++;
  return length;
}
