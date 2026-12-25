import { NotImplementedError } from '@riftydev/io';

/** The options git 2.53 has for one verb. A name is what git answers for; rifty may lack it. */
export interface VerbOptions {
  readonly verb: string;
  readonly usage: string;
  /** Long name, or a letter without one → its letter, then `=` if it needs a value or `?` if it may have one attached. */
  readonly names: Readonly<Record<string, string>>;
}

/** What git answers before it does anything. */
export class GitUsageError extends Error {
  constructor(
    message: string,
    readonly exitCode: 128 | 129 = 129,
  ) {
    super(message);
    this.name = 'GitUsageError';
  }
}

export interface ParsedOptions {
  /** In order; `no-` stays in the name. */
  readonly options: { readonly name: string; readonly value?: string }[];
  readonly operands: string[];
}

/** An option git has and rifty lacks. Its value is not repeated: it may hold a password. */
export const lacking = ({ verb }: VerbOptions, name: string): Error =>
  new NotImplementedError(`git.${verb}.${name}`);

/** A line as git reads one: clusters, attached values, `--no-`, unique prefixes. */
export function parseOptions(verb: VerbOptions, args: readonly string[]): ParsedOptions {
  const { names, usage } = verb;
  const words = Object.keys(names).filter((name) => name.length > 1);
  const long = [...new Set(words.flatMap((name) => [name, `no-${name}`]))];
  const kindOf = (name: string): string => names[name]?.replace(/^\w/, '') ?? '';
  const options: { name: string; value?: string }[] = [];
  const operands: string[] = [];
  const rest = [...args];
  for (let arg = rest.shift(); arg !== undefined; arg = rest.shift()) {
    if (arg === '--') {
      operands.push(...rest);
      break;
    }
    if (!arg.startsWith('-') || arg === '-') {
      operands.push(arg);
    } else if (arg.startsWith('--')) {
      const [, typed = '', value] = /^--([^=]*)(?:=(.*))?$/s.exec(arg) ?? [];
      const fits = long.includes(typed)
        ? [typed]
        : long.filter((option) => option.startsWith(typed));
      // The two git names, most often.
      const [name, other] = fits.slice(-2);
      if (name === undefined) throw new GitUsageError(`unknown option \`${typed}'\n${usage}`);
      if (other !== undefined) {
        throw new GitUsageError(
          `ambiguous option: ${typed} (could be --${name} or --${other})\n${usage}`,
        );
      }
      const kind = kindOf(name);
      if (value !== undefined && kind === '') {
        throw new GitUsageError(`option \`${name}' takes no value`);
      }
      const given = value ?? (kind === '=' ? rest.shift() : undefined);
      if (kind === '=' && given === undefined) {
        throw new GitUsageError(`option \`${name}' requires a value`);
      }
      options.push({ name, ...(given === undefined ? {} : { value: given }) });
    } else {
      const lettered = (letter: string) =>
        Object.keys(names).find((key) => names[key]?.startsWith(letter));
      const word = arg.slice(1);
      // `-amend`, not `-a -m end`; a first letter that takes a value takes the rest.
      if (
        word.length > 2 &&
        kindOf(lettered(word.charAt(0)) ?? '') === '' &&
        long.some((option) => option.startsWith(word))
      ) {
        throw new GitUsageError(`did you mean \`--${word}\` (with two dashes)?`);
      }
      for (let i = 1; i < arg.length; i++) {
        const letter = arg[i] as string;
        const name = lettered(letter);
        if (name === undefined || !/\w/.test(letter)) {
          throw new GitUsageError(`unknown switch \`${letter}'\n${usage}`);
        }
        if (kindOf(name) === '') {
          options.push({ name });
          continue;
        }
        const given = arg.slice(i + 1) || (kindOf(name) === '=' ? rest.shift() : undefined);
        if (kindOf(name) === '=' && given === undefined) {
          throw new GitUsageError(`switch \`${letter}' requires a value`);
        }
        options.push({ name, ...(given === undefined ? {} : { value: given }) });
        break;
      }
    }
  }
  return { options, operands };
}
