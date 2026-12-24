/**
 * Lines of `${…}`, `$((…))` and `case`: those of `fixtures/expansion-lines.txt`, where `⏎` is a line
 * break, and random ones. dash is asked only what POSIX settles: a trim of `$@` or `$*` it leaves open.
 */
import { readFileSync } from 'node:fs';

const text = readFileSync(new URL('../fixtures/expansion-lines.txt', import.meta.url), 'utf8');
const [shared, bashOnly] = text.split('# bash\n').map((part) =>
  part
    .split('\n')
    .filter((line) => line !== '' && line !== '# both shells')
    .map((line) => line.replaceAll('⏎', '\n')),
) as [string[], string[]];

export const written = (dash: boolean): readonly string[] =>
  dash ? shared.filter((line) => !/\$\{[@*][#%]/u.test(line)) : [...shared, ...bashOnly];

const VALUE = [...'ab./*?[- \\x&"~:', 'ab', '  '];
const PATTERN = [
  ...['a', 'b', 'ab', '*', '?', '.', '[ab]', '[!a]', '[a-c]', '[[:alpha:]]', '[', '"*"', "'?'"],
  ...['\\*', '\\/', '\\\\', '" "', '$p', '"$p"', '${e}', '${y:-a}', '$(echo b)'],
];
// Not `"$x"`: bash 5.3 misreads `"${x:+"q r""$x"a}"`.
const WORD = [
  ...['a', 'b c', ' ', '"q r"', "'s t'", '$x', '$n', '${n}', '~', '\\ ', '$((1+1))', '*', ':'],
];
const NUMBER = ['0', '1', '2', '3', '7', '10', '-1', 'i', 'j', 'k', '(i)', '$i', '010', '0x1f'];
const BINARY = [
  ...['+', '-', '*', '/', '%', '<<', '>>', '<', '<=', '>', '>=', '==', '!=', '&', '|', '^'],
  ...['&&', '||'],
];

export function random(dash: boolean, seed: number, count: number): string[] {
  let state = seed;
  const below = (limit: number): number => {
    state = (Math.imul(state, 1_103_515_245) + 12_345) >>> 0;
    return (state >>> 8) % limit;
  };
  const pick = <T>(from: readonly T[]): T => from[below(from.length)]!;
  const many = (max: number, from: readonly string[]): string =>
    Array.from({ length: below(max) }, () => pick(from)).join('');
  const pattern = (): string => many(4, PATTERN) || 'b';
  const word = (depth: number): string => {
    const operator = pick([':-', '-', ':+', '+']);
    const inner = depth > 0 ? [`\${${pick(['x', 'n', 'e'])}${operator}${word(depth - 1)}}`] : [];
    return many(4, [...WORD, ...inner]);
  };
  const expression = (depth: number): string => {
    if (depth <= 0 || below(5) === 0) return pick(NUMBER);
    const inner = (): string => expression(depth - 1);
    const assign = pick(['=', '+=', '-=', '*=', '|=', '^=', '<<=']);
    switch (below(8)) {
      case 0:
        return `(${inner()})`;
      case 1:
        return `${pick(['-', '!', '~', '+', '- '])}${inner()}`;
      case 2:
        return `${inner()}?${inner()}:${inner()}`;
      case 3:
        return `(${pick(['i', 'j', 'k'])}${assign}${inner()})`;
      default:
        return `${inner()}${pick([' ', ''])}${pick(BINARY)} ${inner()}`;
    }
  };
  const posix = (): string => {
    const name = pick(['x', 'x', 'y', 'n', 'e', '1', '#', ...(dash ? [] : ['@', '*'])]);
    const operator = pick([':-', '-', ':+', '+', ':=', '=', ':?', '?']);
    switch (below(9)) {
      case 0:
      case 1:
        return `\${${name}${pick(['#', '##', '%', '%%'])}${pattern()}}`;
      case 2:
      case 3:
        return `\${${pick(['x', 'n', 'e', '@', '1', '2'])}${operator}${word(1)}}`;
      case 4:
        return `\${#${pick(['x', 'n', 'e', '1'])}}`;
      case 5:
        return `$((${expression(3)}))`;
      case 6:
        return `$${pick(['@', '*', name])}`;
      case 7:
        return pick(['a', 'z', 'b ', "'c d'"]);
      default:
        return `\${x${pick(['#', '%'])}$p}`;
    }
  };
  const bash = (): string => {
    const by = pick(['', 'X', '&', '"&"', '$p', '\\&', '[&]']);
    const from = pick(['0', '1', '2', ' -1', ' -2', 'n', 'i']);
    switch (below(5)) {
      case 0:
        return `\${x${pick(['/', '//', '/#', '/%'])}${pattern()}/${by}}`;
      case 1:
        return `\${x:${from}${pick(['', ':1', ':0', ':2', ':-1'])}}`;
      case 2:
        return `\${x${pick(['^', '^^', ',', ',,'])}${pick(['', '[ab]', '?', 'a'])}}`;
      case 3:
        return `\${@:${pick(['0', '1', '2', ' -1'])}${pick(['', ':1'])}}`;
      default:
        return `$((${pick(['i++', '--j', 'k--', 'i**2', '2**3', '1,2'])}))`;
    }
  };
  const value = (): string => `'${many(7, VALUE)}'`;
  const line = (): string => {
    const glob = pick(['a*', '?', '[ab]', '*', '\\*', 'a', '', '.']);
    const set = `x=${value()}; y=${value()}; p='${glob}'; e=; i=${below(5)}; j=${below(9) - 4}`;
    const start = `set -f; ${set}; set -- ${value()} b`;
    if (below(4) === 0) {
      const subject = pick(['$x', '"$x"', '$y', 'a']);
      return `${start}; case ${subject} in ${pattern()}) echo A;; ${pattern()}|b) echo B;; *) echo C;; esac`;
    }
    const words = Array.from({ length: 1 + below(3) }, () => {
      const one = dash || below(2) ? posix() : bash();
      return below(2) ? `"${one}"` : one;
    }).join(pick(['', ' ', '-']));
    return `${start}; for w in ${words}; do printf "[%s]\\n" "$w"; done; printf "%s\\n" "$x|$e|$n|$i|$j|$k"`;
  };
  return Array.from({ length: count }, line);
}
