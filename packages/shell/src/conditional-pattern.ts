/** Bash enables extended globs on the right of [[ == ]] even with shopt extglob off.
 * Each step takes all possible positions at once, so repeated alternatives cannot backtrack. */
import { NotImplementedError } from '@riftydev/io/internal/primitives';
import { findClassEnd, patternSource } from './commands/_glob.ts';
import { matches } from './pattern.ts';

type Positions = Set<number>;
type Step = (starts: Positions) => Positions;

export function conditionalPattern(text: string, pattern: string): boolean {
  if (!/[?*+@!]\(/u.test(pattern)) return matches(text, pattern, { dash: false });
  const chars = [...text];
  let i = 0;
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
  function sequence(depth: number): Step {
    if (depth > 128) throw new NotImplementedError('shell.nesting', 'extended glob');
    const steps: Step[] = [];
    while (i < pattern.length && !(depth && '|)'.includes(pattern[i]!))) {
      const start = i;
      const c = pattern[i++]!;
      if ('?*+@!'.includes(c) && pattern[i] === '(') {
        const choices: Step[] = [];
        do {
          i++;
          choices.push(sequence(depth + 1));
        } while (pattern[i] === '|');
        if (pattern[i] !== ')')
          throw new NotImplementedError('shell.pattern', 'unclosed extended glob');
        i++;
        steps.push(group(c, choices));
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
  return sequence(0)(new Set([0])).has(chars.length);
}
