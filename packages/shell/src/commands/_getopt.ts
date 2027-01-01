/** glibc `getopt_long` as GNU tools read argv: clusters, attached values, abbreviated long names, operands anywhere. */

export interface OptionTable {
  /** Option letters; `:` after one = it takes a value (`n:c:qv`), `::` = only one attached. */
  readonly short: string;
  /** Long name → its option's name; `:` after it = it takes a value, `::` = only as `--name=value`. */
  readonly long: Readonly<Record<string, string>>;
  /** What the tool prints between a usage error and its `--help` line. */
  readonly usage?: string;
  /** Options end at the first operand: the rest is another command's line. */
  readonly leading?: true;
}

/**
 * An option in argv order: its table name and value, and the word it stands in.
 * `error`: the usage error that ends the reading.
 */
export type ReadOption =
  | {
      readonly name: string;
      readonly value: string;
      readonly word: number;
      readonly error?: undefined;
    }
  | { readonly error: string; readonly unknownOption?: string };

/** The line GNU tools print under a usage error. */
export const tryHelp = (cmd: string): string => `Try '${cmd} --help' for more information.`;

/** Yields the options of `args`; what is no option goes to `operands`. */
export function* getopt(
  cmd: string,
  args: readonly string[],
  table: OptionTable,
  operands: string[],
): Generator<ReadOption> {
  const usage = table.usage === undefined ? '' : `${table.usage}\n`;
  const fail = (what: string, unknownOption?: string): ReadOption => ({
    unknownOption,
    error: `${cmd}: ${what}\n${usage}${tryHelp(cmd)}`,
  });
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === '--') {
      operands.push(...args.slice(i + 1));
      return;
    }
    if (arg === '-' || !arg.startsWith('-')) {
      if (table.leading) {
        operands.push(...args.slice(i));
        return;
      }
      operands.push(arg);
      continue;
    }
    if (arg.startsWith('--')) {
      const eq = arg.indexOf('=');
      const typed = eq === -1 ? arg.slice(2) : arg.slice(2, eq);
      const near = Object.keys(table.long).filter((name) => name.startsWith(typed));
      const found = near.includes(typed) ? [typed] : near;
      if (found.length === 0) return yield fail(`unrecognized option '${arg}'`, `--${typed}`);
      // Names of one option (`--quiet`, `--silent`) are no ambiguity.
      if (new Set(found.map((name) => table.long[name])).size > 1) {
        const others = found.filter((name) => table.long[name] !== table.long[found[0]!]);
        const names = [found[0]!, ...others].map((name) => `'--${name}'`).join(' ');
        return yield fail(`option '${arg}' is ambiguous; possibilities: ${names}`);
      }
      const option = table.long[found[0]!]!;
      const name = option.replace(/:+$/, '');
      if (name === option && eq !== -1) {
        return yield fail(`option '--${found[0]}' doesn't allow an argument`);
      }
      if (name === option || (option.endsWith('::') && eq === -1)) {
        yield { name, value: '', word: i };
        continue;
      }
      const word = i;
      const value = eq === -1 ? args[++i] : arg.slice(eq + 1);
      if (value === undefined) return yield fail(`option '--${found[0]}' requires an argument`);
      yield { name, value, word };
      continue;
    }
    const letters = [...arg.slice(1)];
    for (let k = 0; k < letters.length; k++) {
      const name = letters[k]!;
      const at = name === ':' ? -1 : table.short.indexOf(name);
      if (at === -1) return yield fail(`invalid option -- '${name}'`, `-${name}`);
      if (table.short[at + 1] !== ':') {
        yield { name, value: '', word: i };
        continue;
      }
      const attached = letters.slice(k + 1).join('');
      const word = i;
      const optional = table.short[at + 2] === ':';
      const value = attached === '' && !optional ? args[++i] : attached;
      if (value === undefined) return yield fail(`option requires an argument -- '${name}'`);
      yield { name, value, word };
      break;
    }
  }
}
