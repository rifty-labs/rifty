/**
 * How much `grep -o` reads to find where matches begin, counted and not timed: characters taken from
 * the line and steps of the pattern followed. One row for each way it searches.
 */
import { expect, it } from 'vitest';
import { parsePattern } from '../src/commands/_posix-regex.ts';
import { lineMatcher } from '../src/commands/_regex-match.ts';

/** Every match of `pattern` in `line`, and the work done a character of it. */
function search(pattern: string, line: string): { found: string[]; work: number } {
  const matcher = lineMatcher([parsePattern(pattern, true, false).node]);
  const { codePointAt } = String.prototype;
  const { add } = Set.prototype;
  const found: string[] = [];
  let work = 0;
  String.prototype.codePointAt = function (at) {
    work++;
    return codePointAt.call(this, at);
  };
  // The automaton notes each step it follows in a set.
  Set.prototype.add = function (step) {
    work++;
    return add.call(this, step);
  };
  try {
    for (let at = 0; ; ) {
      const match = matcher.find(line, at);
      if (match === null) break;
      found.push(line.slice(...match));
      at = match[1];
    }
  } finally {
    String.prototype.codePointAt = codePointAt;
    Set.prototype.add = add;
  }
  return { found, work: work / line.length };
}

it('a minified bundle: a few places match, much of the line looks like the end of a match', () => {
  let seed = 1;
  const code = Array.from({ length: 4000 }, () => {
    seed = (seed * 48_271) % 0x7fffffff;
    return `${'e.t(r,n[o]);'.slice(seed % 11)}${seed % 1000}`;
  }).join('');
  const { found, work } = search('version.{0,200}[0-9.]+', `${code}t.version="4.4.0";${code}`);
  expect(found).toEqual([expect.stringMatching(/^version="4\.4\.0";.{150,}\d$/)]);
  expect(work).toBeLessThan(50);
});

it('a long word: each letter of it could begin a match, none does', () => {
  const { found, work } = search('[a-z]*=[0-9]*', `${'a'.repeat(5000)};x=1`);
  expect(found).toEqual(['x=1']);
  expect(work).toBeLessThan(50);
});
