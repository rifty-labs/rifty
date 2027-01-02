/** Non-interactive bash. The program name, $0 and the executable it found are independent. */
import { NotImplementedError } from '@riftydev/io/internal/primitives';
import type { FsSync } from '@riftydev/vfs';
import { type Flag, SET_LETTERS, SET_NAMES, setLetters } from './builtin-options.ts';
import { reach, spellings } from './program-dirs.ts';
import type { Source } from './script-tree.ts';
import type { ShLine } from './sh-invocation.ts';
import { shText } from './sh-open.ts';

export interface BashStart {
  readonly path: string;
  readonly file?: string;
  /** A login bash's operand, opened after its profiles; `name`: bash's in the diagnostic. */
  readonly opens?: { readonly operand: string; readonly name: string };
  readonly login: boolean;
  readonly locale: 'utf8' | 'C';
  /** `SHELLOPTS` names on besides `set`'s flags, and `BASHOPTS`: as bash keeps them. */
  readonly shellopts: readonly string[];
  readonly bashopts: string;
}

const names = (list: string): ReadonlySet<string> => new Set(list.split(' '));
/** `set -o` and `shopt` names on in every non-interactive bash. */
const SET_START = 'braceexpand hashall interactive-comments'.split(' ');
const SHOPT_START =
  'checkwinsize cmdhist complete_fullquote extquote force_fignore globasciiranges globskipdots hostcomplete interactive_comments patsub_replacement progcomp promptvars sourcepath'.split(
    ' ',
  );
/**
 * Those that change nothing rifty's bash runs: a terminal's, the history's, a translation's, or of
 * what it refuses by name itself (`trap … ERR`, `alias`, `&`, arrays, `{fd}>`). An interactive
 * bash that exports its own names them.
 */
const SET_IDLE = names(
  'emacs errtrace functrace histexpand history ignoreeof monitor nolog notify privileged vi',
);
const SHOPT_IDLE = names(
  'array_expand_once assoc_expand_once autocd cdspell checkhash checkjobs direxpand dirspell expand_aliases histappend histreedit histverify huponexit lithist mailwarn no_empty_cmd_completion noexpand_translation progcomp_alias varredir_close',
);
/** Those that change what a program does: refused. */
const SET_REFUSED = names('keyword noclobber noexec onecmd physical posix verbose');
const SHOPT_REFUSED = names(
  'bash_source_fullpath cdable_vars compat31 compat32 compat40 compat41 compat42 compat43 compat44 dotglob execfail extdebug extglob failglob globstar gnu_errfmt inherit_errexit lastpipe localvar_inherit localvar_unset nocaseglob nocasematch nullglob shift_verbose xpg_echo',
);

/** `SHELLOPTS` as bash keeps it. */
export const shellopts = (
  on: Readonly<Record<Flag, boolean>>,
  { shellopts: kept }: BashStart,
): string => [...kept, ...[...SET_NAMES].filter((name) => on[name as Flag])].sort().join(':');

/** `-o name` of `test` and `[[`; `bash`: none at a terminal. */
export const optionOn = (
  name: string,
  on: Readonly<Record<Flag, boolean>>,
  bash?: BashStart,
): boolean =>
  SET_NAMES.has(name) ? on[name as Flag] : (bash?.shellopts ?? SET_START).includes(name);

/** bash's `extract_colon_unit`: a leading `:` is an empty name and the separator after it. */
function colonUnits(value: string): string[] {
  const units: string[] = [];
  for (let at = 0; at < value.length; ) {
    let end = at > 0 && value[at] === ':' ? at + 1 : at;
    const start = end;
    while (end < value.length && value[end] !== ':') end++;
    units.push(value.slice(start, end));
    at = end === start && end < value.length ? end + 1 : end;
  }
  return units;
}

/**
 * bash turns on what `SHELLOPTS` and `BASHOPTS` of its environment name, after its own options; a
 * name it lacks is told (`SHELLOPTS`) or skipped. One rifty would run otherwise is refused first.
 * `told`: what bash tells.
 */
function inheritedOptions(env: Readonly<Record<string, string>>, flags: Set<Flag>, name: string) {
  let told = '';
  const set = new Set(SET_START);
  for (const option of colonUnits(env.SHELLOPTS ?? '')) {
    if (SET_REFUSED.has(option)) throw new NotImplementedError('shell.SHELLOPTS', option);
    if (SET_NAMES.has(option)) flags.add(option as Flag);
    else if (SET_IDLE.has(option)) set.add(option);
    else if (!set.has(option)) told += `${name}: line 0: ${option}: invalid option name\n`;
  }
  const shopt = new Set(SHOPT_START);
  // A `privileged` bash does not read it.
  for (const option of set.has('privileged') ? [] : (env.BASHOPTS?.split(':') ?? [])) {
    if (SHOPT_REFUSED.has(option)) throw new NotImplementedError('shell.BASHOPTS', option);
    if (SHOPT_IDLE.has(option)) shopt.add(option);
  }
  return { told, set: [...set], shopt: [...shopt] };
}

export function bashInvocation(
  argv: readonly string[],
  path: string,
  name: string,
  fs: FsSync,
  { cwd, env }: { cwd: string; env: Readonly<Record<string, string>> },
): (ShLine & { text: string; told: string }) | { code: number; message: string } {
  const flags = new Set<Flag>();
  let login = name.startsWith('-');
  let profiles = true;
  let start = 0;
  while (argv[start]?.startsWith('--') && argv[start] !== '--') {
    const option = argv[start++]!;
    if (option === '--login') login = true;
    else if (option === '--noprofile') profiles = false;
    else if (option !== '--norc')
      throw new NotImplementedError('child_process.bash.invocation', option);
  }
  const { options, rest } = setLetters(argv.slice(start));
  let command = false;
  for (const { letter, on, value } of options) {
    if (letter === 'l') login = on;
    else if (letter === 'c' && on) command = true;
    else {
      const option = letter === 'o' ? value : SET_LETTERS[letter];
      if (!option || !SET_NAMES.has(option))
        throw new NotImplementedError(
          'child_process.bash.invocation',
          (on ? '-' : '+') + letter + (value ? ` ${value}` : ''),
        );
      if (on) flags.add(option as Flag);
      else flags.delete(option as Flag);
    }
  }
  const offset = start + rest;

  if (env.BASH_ENV !== undefined) throw new NotImplementedError('shell.BASH_ENV');
  // `-` ends the options as `--` does, once: after `--` it is the operand.
  const ended = rest > 0 && argv[offset - 1] === '--';
  const [input, ...args] = argv.slice(offset + Number(!ended && argv[offset] === '-'));
  if (command && input === undefined)
    return { code: 2, message: `${name}: -c: option requires an argument\n` };
  const { told, set, shopt } = inheritedOptions(env, flags, name);
  const bash: BashStart = {
    path,
    login: login && profiles,
    locale: /utf-?8/iu.test(env.LC_ALL || env.LC_CTYPE || env.LANG || '') ? 'utf8' : 'C',
    shellopts: set,
    bashopts: (login ? [...shopt, 'login_shell'] : shopt).sort().join(':'),
  };
  if (input === undefined) throw new NotImplementedError('child_process.bash.invocation', 'stdin');
  if (command)
    return {
      text: input,
      zero: args[0] ?? name,
      params: args.slice(1),
      options: flags,
      bash,
      told,
    };
  // bash runs the profiles first: they may change the directory, `PATH` or the file itself.
  if (bash.login)
    return {
      text: '',
      zero: input,
      params: args,
      options: flags,
      bash: { ...bash, opens: { operand: input, name } },
      told,
    };
  const opened = openBashFile(fs, { operand: input, name }, cwd, env.PATH);
  if ('code' in opened) return { ...opened, message: `${told}${opened.message}` };
  const { file, text } = opened;
  return { text, zero: input, params: args, options: flags, bash: { ...bash, file }, told };
}

/** bash opens the operand first, then searches PATH for a bare name. Only BASH_SOURCE follows it. */
export function openBashFile(
  fs: FsSync,
  { operand, name }: NonNullable<BashStart['opens']>,
  cwd: string,
  path = '',
): { file: string; text: string } | { code: number; message: string } {
  let file = operand;
  let found = reach(fs, cwd, file);
  if (found.kind === 'missing' && found.code === 'ENOENT' && !file.includes('/')) {
    for (const candidate of spellings(file, path)) {
      const entry = reach(fs, cwd, candidate);
      if (entry.kind !== 'file') continue;
      file = candidate;
      found = entry;
      break;
    }
  }
  if (found.kind === 'missing') {
    const reason = {
      ENOENT: 'No such file or directory',
      ENOTDIR: 'Not a directory',
      ELOOP: 'Too many levels of symbolic links',
    }[found.code];
    return {
      code: found.code === 'ENOENT' ? 127 : 126,
      message: `${name}: ${operand}: ${reason}\n`,
    };
  }
  if (found.kind !== 'file') return { code: 126, message: `${file}: ${file}: Is a directory\n` };
  return { file, text: shText(file, fs.readFileBytesSync(found.path)) };
}

export function loginProfiles(fs: FsSync, home: string | undefined): Source[] {
  const profiles: Source[] = [];
  const add = (file: string) => {
    if (!fs.statSyncOrNull(file)?.isFile) return false;
    profiles.push({ file, text: shText(file, fs.readFileBytesSync(file)) });
    return true;
  };
  add('/etc/profile');
  if (home) ['.bash_profile', '.bash_login', '.profile'].some((name) => add(`${home}/${name}`));
  return profiles;
}

/** Bash always computes these, even when imported. The others may start as ordinary variables. */
const dynamic =
  /^(?:BASHPID|BASH_ARGC|BASH_ARGV|BASH_LINENO|BASH_SUBSHELL|BASH_COMMAND|BASHOPTS|SHELLOPTS|EPOCHREALTIME|SRANDOM|PPID|PIPESTATUS)$/u;
const initial =
  /^(?:UID|EUID|HOSTNAME|MACHTYPE|HOSTTYPE|GROUPS|DIRSTACK|BASH_ARGV0|BASH_EXECUTION_STRING|_)$/u;
export interface BashRead {
  readonly locale: BashStart['locale'];
  readonly known: Set<string>;
}

/** `$NAME` of these reads as empty where rifty or its environment has none. */
const held =
  /^(?:BASH|BASH_(?:LOADABLES_PATH|MONOSECONDS|VERSION)|COMP_WORDBREAKS|HISTCMD|OPTERR|OPTIND|SHELL|SHLVL|TERM)$/u;
/** An interactive bash's besides. */
const interactive = /^(?:COLUMNS|HIST(?:FILE|FILESIZE|SIZE)|LINES|MAILCHECK|PS[12])$/u;
/** bash always holds it; unset here, rifty lacks its value. */
export const unknownBashVariable = (name: string, terminal: boolean): boolean =>
  dynamic.test(name) ||
  initial.test(name) ||
  held.test(name) ||
  (terminal && interactive.test(name));

/** bash's own arrays (live `bash`, `bash -i` 5.3.9: `compgen -A arrayvar`, and those a run sets). */
const BASH_ARRAYS =
  /^(?:BASH_ALIASES|BASH_ARGC|BASH_ARGV|BASH_CMDS|BASH_LINENO|BASH_REMATCH|BASH_SOURCE|BASH_VERSINFO|COMP_WORDS|COPROC|DIRSTACK|FUNCNAME|GROUPS|PIPESTATUS)$/u;
/** Names bash computes on each read; `OPTIND` reads its writes as arithmetic. */
const COMPUTED_NAMES =
  /^(?:BASHPID|BASH_COMMAND|BASH_MONOSECONDS|BASH_SUBSHELL|EPOCHREALTIME|EPOCHSECONDS|HISTCMD|LINENO|OPTIND|RANDOM|SECONDS|SRANDOM)$/u;
/**
 * An array form (`x[i]`, `x[@]`, `x+=(…)`) of a name bash holds itself, where rifty has not bash's
 * value: one of bash's arrays, a computed name, or one rifty holds no value of (`held`: it does).
 */
export const ownArrayRefused = (name: string, held: boolean, terminal: boolean): boolean =>
  BASH_ARRAYS.test(name) ||
  COMPUTED_NAMES.test(name) ||
  (!held && (unknownBashVariable(name, terminal) || /^(?:HISTFILE|MAILCHECK|PS[12])$/u.test(name)));

/** Without `read` (a terminal's line) a name its session may hold passes. */
export function checkBashVariable(name: string, read?: BashRead): void {
  if (dynamic.test(name) || (read && initial.test(name) && !read.known.has(name)))
    throw new NotImplementedError('shell.special-parameter', name);
}

export function shellLevel(value = ''): string {
  const n = /^[+-]?\d+$/u.test(value.trim()) ? Number(value) : 0;
  return String(n >= 999 || !Number.isSafeInteger(n) ? 1 : Math.max(0, n + 1));
}
