/** Bash enables extended globs on the right of [[ == ]] even with shopt extglob off.
 * Each step takes all possible positions at once, so repeated alternatives cannot backtrack. */
import { NotImplementedError } from '@riftydev/io/internal/primitives';
import { findClassEnd, patternSource } from './commands/_glob.ts';
import { matches } from './pattern.ts';

type Positions = Set<number>;
type Step = (starts: Positions) => Positions;

/** The alternatives of the group whose text starts at `from`, and where its `)` is; none: unclosed. */
function alternatives(pattern: string, from: number): { list: string[]; end: number } | undefined {
  const list: string[] = [];
  let level = 0;
  let start = from;
  for (let i = from; i < pattern.length; i++) {
    const c = pattern[i]!;
    if (c === '\\') i++;
    else if (c === '[') {
      const end = findClassEnd(pattern, i);
      // bash: an open bracket hides the group's `)`.
      if (end < 0) return;
      i = end;
    } else if (c === '(') level++;
    else if (c === ')' && level-- === 0)
      return { list: [...list, pattern.slice(start, i)], end: i };
    else if (c === '|' && level === 0) {
      list.push(pattern.slice(start, i));
      start = i + 1;
    }
  }
  return;
}

export function conditionalPattern(text: string, whole: string): boolean {
  if (!/[?*+@!]\(/u.test(whole)) return matches(text, whole, { dash: false });
  const chars = [...text];
  const suffix = (start: number) => {
    const out: Positions = new Set();
    for (let j = start; j <= chars.length; j++) out.add(j);
    return out;
  };
  const group = (op: string, choices: Step[]): Step => {
    const once = (starts: Positions) => {
      const out: Positions = new Set();
      for (const choice of choices) for (const n of choice(starts)) out.add(n);
      return out;
    };
    if (op === '!')
      return (starts) => {
        const out: Positions = new Set();
        for (const n of starts) {
          const forbidden = once(new Set([n]));
          for (const end of suffix(n)) if (!forbidden.has(end)) out.add(end);
        }
        return out;
      };
    return (starts) => {
      let more = once(starts);
      if (op === '@') return more;
      const out = new Set(op === '+' ? [] : starts);
      while (more.size) {
        for (const pos of more) out.add(pos);
        if (op === '?') break;
        more = once(more);
        for (const pos of more) if (out.has(pos)) more.delete(pos);
      }
      return out;
    };
  };
  function sequence(pattern: string, depth: number): Step {
    if (depth > 128) throw new NotImplementedError('shell.nesting', 'extended glob');
    const steps: Step[] = [];
    for (let i = 0; i < pattern.length; ) {
      const start = i;
      const c = pattern[i++]!;
      if ('?*+@!'.includes(c) && pattern[i] === '(') {
        const found = alternatives(pattern, i + 1);
        if (!found) throw new NotImplementedError('shell.pattern', 'unclosed extended glob');
        steps.push(
          group(
            c,
            found.list.map((choice) => sequence(choice, depth + 1)),
          ),
        );
        i = found.end + 1;
      } else if (c === '*') {
        steps.push((starts) => {
          let first = chars.length + 1;
          for (const n of starts) first = Math.min(n, first);
          return suffix(first);
        });
      } else {
        if (c === '[') i = Math.max(i, findClassEnd(pattern, start) + 1);
        if (c === '\\' && i < pattern.length) i++;
        if (pattern.codePointAt(i - 1)! > 0xffff) i++;
        const re = new RegExp(
          `^${patternSource(pattern.slice(start, i), { path: false, bash: true })}$`,
          'u',
        );
        steps.push((starts) => {
          const out: Positions = new Set();
          for (const n of starts) if (n < chars.length && re.test(chars[n]!)) out.add(n + 1);
          return out;
        });
      }
    }
    return (starts) => steps.reduce((positions, step) => step(positions), starts);
  }
  return sequence(whole, 0)(new Set([0])).has(chars.length);
}
