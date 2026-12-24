/**
 * Who answers one `npm …`: rifty's own commands, the original npm of the image, or a named
 * refusal. The one table for a typed `npm` and for `npm` started by a program.
 */
import { takeIgnoreScripts } from './npm-ignore-scripts.ts';
import { takeLogLevel } from './npm-log.ts';
import {
  NPM_ALIASES,
  NPM_COMMANDS,
  NPM_FLAGS,
  NPM_SHORTHANDS,
  NPM_TEXT_OPTIONS,
  NPM_VALUE_OPTIONS,
} from './npm-names.ts';

export type NpmRoute =
  /** `args`: `--prefix`, the command by its name, the other words in order. A script's `--prefix` has only log level options before it. */
  | { readonly by: 'rifty'; readonly args: readonly string[] }
  | { readonly by: 'original' }
  | { readonly by: 'refusal'; readonly command: string; readonly instead: string };

/** npm's files, in the image. `npm …` is `node <NPM_CLI> …` here on every path to it. */
export const NPM_ROOT = '/usr/local/lib/node_modules/npm';
export const NPM_CLI = `${NPM_ROOT}/bin/npm-cli.js`;
export const NPX_CLI = `${NPM_ROOT}/bin/npx-cli.js`;

const INSTALLS = new Set(['install', 'uninstall']);
const SCRIPTS = new Set(['run', 'test', 'start', 'stop', 'restart']);

/** They change the installed tree, which rifty's own install keeps the record of. */
const REFUSED: Readonly<Record<string, string>> = {
  ci: 'run npm install, which keeps to package-lock.json',
  update: 'run npm install <package>@<range>',
  dedupe: 'delete node_modules and package-lock.json, then run npm install',
  prune: 'run npm install',
  rebuild: 'delete node_modules, then run npm install',
  link: 'publish the package, or copy its files into the project',
  shrinkwrap: 'package-lock.json already records the same versions',
  edit: 'edit the file under node_modules directly',
  'install-test': 'run npm install && npm test',
  'install-ci-test': 'run npm install && npm test',
  'audit fix': 'run npm install <package>@<fixed version>',
  'init --workspace': 'write its package.json with npm init -y in its own directory',
  'version --workspace': 'set the version in its package.json',
};

/** abbrev: a name, or a prefix only one name has. */
function expand(names: readonly string[], text: string): string | undefined {
  if (names.includes(text)) return text;
  if (text === '') return undefined;
  const matches = names.filter((name) => name.startsWith(text));
  return matches.length === 1 ? matches[0] : undefined;
}

const COMMAND_NAMES = [...NPM_COMMANDS, ...Object.keys(NPM_ALIASES)];

/** npm's `deref` (lib/utils/cmd-list.js). */
export function npmCommandName(typed: string): string | undefined {
  const text = typed.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
  if (NPM_COMMANDS.includes(text)) return text;
  let name = NPM_ALIASES[text] ?? expand(COMMAND_NAMES, text);
  while (name !== undefined && NPM_ALIASES[name]) name = NPM_ALIASES[name];
  return name;
}

const FLAGS = new Set(NPM_FLAGS);
const TEXT = new Set(NPM_TEXT_OPTIONS);
const VALUES = new Set(NPM_VALUE_OPTIONS);
const OPTIONS = [...NPM_FLAGS, ...NPM_TEXT_OPTIONS, ...NPM_VALUE_OPTIONS];
const SHORT_NAMES = Object.keys(NPM_SHORTHANDS);

/** nopt's `resolveShort`: the options a shorthand stands for, `null` when it is none. */
function shorthand(name: string): readonly string[] | null {
  if (OPTIONS.includes(name)) return null;
  if (NPM_SHORTHANDS[name]) return [NPM_SHORTHANDS[name]];
  const letters = [...name];
  if (letters.length > 0 && letters.every((letter) => NPM_SHORTHANDS[letter]))
    return letters.map((letter) => NPM_SHORTHANDS[letter]!);
  if (expand(OPTIONS, name)) return null;
  const long = expand(SHORT_NAMES, name);
  return long === undefined ? null : [NPM_SHORTHANDS[long]!];
}

export interface NpmArguments {
  /** The command and its operands. */
  readonly remain: readonly string[];
  /** `argv` less the command. */
  readonly rest: readonly string[];
  readonly usage: boolean;
  readonly version: boolean;
  /** `--workspace <name>` or `--workspaces`. */
  readonly workspaces: boolean;
}

/** npm's own reading of its arguments (nopt with `@npmcli/config`'s types). */
export function parseNpmArguments(argv: readonly string[]): NpmArguments {
  const remain: string[] = [];
  let rest = argv;
  const said = { usage: false, version: false, versions: false, workspaces: false };
  let workspace = false;
  const keep = (index: number, operand = argv[index]!, ...option: string[]) => {
    if (remain.length === 0) rest = [...argv.slice(0, index), ...option, ...argv.slice(index + 1)];
    remain.push(operand);
  };
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]!;
    if (/^-{2,}$/.test(arg)) {
      for (let rest = index + 1; rest < argv.length; rest++) keep(rest);
      break;
    }
    if (!arg.startsWith('-') || arg.length === 1) {
      keep(index);
      continue;
    }
    const equals = arg.indexOf('=');
    const typed = (equals < 0 ? arg : arg.slice(0, equals)).replace(/^-+/, '');
    const inline = equals < 0 ? undefined : arg.slice(equals + 1);
    const options = shorthand(typed) ?? [typed];
    for (const [nth, option] of options.entries()) {
      // A shorthand that carries its value leaves the next argument alone.
      if (option.includes(':')) {
        if (inline !== undefined) keep(index, inline, arg.slice(0, equals));
        continue;
      }
      let name = option;
      let negated = false;
      while (/^no-/i.test(name)) {
        negated = !negated;
        name = name.slice(3);
      }
      const isNo = name !== option;
      name = expand(OPTIONS, name) ?? name;
      const last = nth === options.length - 1;
      const next = last ? (inline ?? argv[index + 1]) : undefined;
      const consume = () => {
        if (inline === undefined) index++;
      };
      if (!isNo && (VALUES.has(name) || TEXT.has(name))) {
        if (next === undefined || /^-{2,}$/.test(next)) continue;
        if (TEXT.has(name) && /^-{1,2}[^-]+/.test(next)) continue;
        if (name === 'workspace') workspace = true;
        consume();
        continue;
      }
      if (!isNo && inline !== undefined && !FLAGS.has(name)) continue;
      let value = !negated;
      if (next === 'true' || next === 'false') {
        value = (next === 'true') !== negated;
        consume();
      } else if (
        next !== undefined &&
        ((name === 'color' && next === 'always') || (name === 'browser' && !/^-[^-]/.test(next)))
      )
        consume();
      // A flag takes no other value: npm reads the word after `=` as an operand.
      else if (inline !== undefined) keep(index, inline, arg.slice(0, equals));
      if (Object.hasOwn(said, name)) said[name as keyof typeof said] = value;
    }
  }
  return {
    remain,
    rest,
    usage: said.usage,
    version: said.version || said.versions,
    workspaces: workspace || said.workspaces,
  };
}

/**
 * A script by its name, `-- <its arguments>`: what rifty's runner reads as npm does. `npm run`
 * without a name lists the scripts; other options and operands are the original's.
 */
function plainScript(command: string, words: readonly string[]): boolean {
  const { rest } = takeIgnoreScripts(takeLogLevel(words).rest);
  const named = command === 'run' ? rest.slice(1) : rest;
  return (
    (command !== 'run' || (rest[0] !== undefined && !rest[0].startsWith('-'))) &&
    (named.length === 0 || named[0] === '--')
  );
}

/** A command by the name {@link REFUSED} has for what it does with these arguments. */
function changeOf(command: string, { remain, workspaces }: NpmArguments): string {
  if (command === 'audit' && remain[1] === 'fix') return 'audit fix';
  // npm links the workspaces into node_modules after both (lib/utils/update-workspaces.js).
  if (workspaces && remain.length === ({ init: 1, version: 2 } as Record<string, number>)[command])
    return `${command} --workspace`;
  return command;
}

/** Where `--prefix` is when only log level options are before it, else -1. */
function leadingPrefix(rest: readonly string[]): number {
  const at = rest.findIndex((word) => word === '--prefix' || word.startsWith('--prefix='));
  return takeLogLevel(rest.slice(0, Math.max(at, 0))).rest.length === 0 ? at : -1;
}

/** Where an install's `--prefix` is, else -1. */
function installPrefix(rest: readonly string[]): number {
  const end = rest.indexOf('--');
  return rest
    .slice(0, end < 0 ? rest.length : end)
    .findIndex((word) => word === '-C' || word === '--prefix' || word.startsWith('--prefix='));
}

export function routeNpm(argv: readonly string[]): NpmRoute {
  const parsed = parseNpmArguments(argv);
  const { remain, rest, usage, version } = parsed;
  // These print and stop, whatever the command.
  if (usage || version || remain.length === 0) return { by: 'original' };
  const command = npmCommandName(remain[0]!);
  if (command === undefined) return { by: 'original' };
  const refused = changeOf(command, parsed);
  if (Object.hasOwn(REFUSED, refused))
    return { by: 'refusal', command: refused, instead: REFUSED[refused]! };
  const at = INSTALLS.has(command) ? installPrefix(rest) : leadingPrefix(rest);
  const inline = rest[at]?.startsWith('--prefix=');
  const prefix = at < 0 ? [] : inline ? [rest[at]!] : ['--prefix', ...rest.slice(at + 1, at + 2)];
  const words = at < 0 ? rest : [...rest.slice(0, at), ...rest.slice(at + prefix.length)];
  if (!(SCRIPTS.has(command) ? plainScript(command, words) : INSTALLS.has(command)))
    return { by: 'original' };
  return { by: 'rifty', args: [...prefix, command, ...words] };
}
