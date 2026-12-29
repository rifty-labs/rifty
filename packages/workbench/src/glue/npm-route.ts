/**
 * Who answers one `npm …`: rifty's own commands, the original npm of the image, or a named
 * refusal. The one table for a typed `npm` and for `npm` started by a program.
 */
import { isReadSetting } from './npm-config.ts';
import {
  NPM_ALIASES,
  NPM_COMMANDS,
  NPM_FLAGS,
  NPM_SHORTHANDS,
  NPM_TEXT_OPTIONS,
  NPM_VALUE_OPTIONS,
} from './npm-names.ts';

export type NpmRoute =
  | { readonly by: 'rifty' }
  | { readonly by: 'original' }
  | {
      readonly by: 'refusal';
      readonly command: string;
      readonly why: string;
      readonly instead: string;
    };

const INSTALLS = new Set(['install', 'ci', 'uninstall']);
const SCRIPTS = new Set(['run', 'test', 'start', 'stop', 'restart']);

/** They change the project's installed tree, which rifty's own install keeps the record of. */
const REFUSED: Readonly<Record<string, string>> = {
  update: 'run npm install <package>@<range>',
  dedupe: 'delete node_modules and package-lock.json, then run npm install',
  prune: 'run npm install',
  rebuild: 'delete node_modules, then run npm install',
  link: 'publish the package, or copy its files into the project',
  shrinkwrap: 'package-lock.json already records the same versions',
  edit: 'edit the file under node_modules directly',
  'install-test': 'run npm install && npm test',
  'install-ci-test': 'run npm ci && npm test',
  'audit fix': 'run npm install <package>@<fixed version>',
};

const RECORD = 'it changes the tree npm install keeps the record of';
/** With all global packages before it, npm's own too, npm then writes its builtin config (`reify-finish.js`). */
const GLOBAL_UPDATE: NpmRoute = {
  by: 'refusal',
  command: 'update -g',
  why: 'npm ends it by writing into its own directory, which is read-only here',
  instead: 'run npm install -g <package>@latest',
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
  /** The options by their whole names. */
  readonly options: readonly string[];
  readonly usage: boolean;
  readonly version: boolean;
  /** `--global`, `--location=global`. */
  readonly global: boolean;
}

/** npm's own reading of its arguments (nopt with `@npmcli/config`'s types). */
export function parseNpmArguments(argv: readonly string[]): NpmArguments {
  const remain: string[] = [];
  const names: string[] = [];
  const said = { usage: false, version: false, versions: false, global: false, location: '' };
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]!;
    if (/^-{2,}$/.test(arg)) {
      remain.push(...argv.slice(index + 1));
      break;
    }
    if (!arg.startsWith('-') || arg.length === 1) {
      remain.push(arg);
      continue;
    }
    const equals = arg.indexOf('=');
    const typed = (equals < 0 ? arg : arg.slice(0, equals)).replace(/^-+/, '');
    const inline = equals < 0 ? undefined : arg.slice(equals + 1);
    const short = shorthand(typed);
    const options = short ?? [typed];
    for (const [nth, option] of options.entries()) {
      // A shorthand that carries its value leaves the next argument alone.
      if (short && option.includes(':')) {
        names.push(option.split(':')[0]!);
        if (inline !== undefined) remain.push(inline);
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
      names.push(name);
      const last = nth === options.length - 1;
      const next = last ? (inline ?? argv[index + 1]) : undefined;
      const consume = () => {
        if (inline === undefined) index++;
      };
      if (!isNo && (VALUES.has(name) || TEXT.has(name))) {
        if (name === 'location') said.location = next ?? '';
        if (next === undefined || /^-{2,}$/.test(next)) continue;
        if (TEXT.has(name) && /^-{1,2}[^-]+/.test(next)) continue;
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
      else if (inline !== undefined) remain.push(inline);
      if (name === 'usage' || name === 'version' || name === 'versions' || name === 'global')
        said[name] = value;
    }
  }
  return {
    remain,
    options: names,
    usage: said.usage,
    version: said.version || said.versions,
    global: said.global || said.location === 'global',
  };
}

/** `env`: npm gives the scripts of a global install `npm_config_global`. */
export function routeNpm(
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>> = {},
): NpmRoute {
  const { remain, options, usage, version, global } = parseNpmArguments(argv);
  // These print and stop, whatever the command.
  if (usage || version || remain.length === 0) return { by: 'original' };
  const command = npmCommandName(remain[0]!);
  if (command === undefined) return { by: 'original' };
  // The global tree is npm's own: the project's record knows nothing of it.
  if (global || env.npm_config_global === 'true')
    return command === 'update' ? GLOBAL_UPDATE : { by: 'original' };
  const refused = command === 'audit' && remain[1] === 'fix' ? 'audit fix' : command;
  if (Object.hasOwn(REFUSED, refused))
    return { by: 'refusal', command: refused, why: RECORD, instead: REFUSED[refused]! };
  // Rifty's runner takes a script by its name; `npm run` alone lists them, and other options of it
  // are the original's.
  const isPlain = (command !== 'run' || remain.length > 1) && options.every(isReadSetting);
  return INSTALLS.has(command) || (SCRIPTS.has(command) && isPlain)
    ? { by: 'rifty' }
    : { by: 'original' };
}
