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
  readonly login: boolean;
  readonly locale: 'utf8' | 'C';
}

export function bashInvocation(
  argv: readonly string[],
  path: string,
  name: string,
  fs: FsSync,
  { cwd, env }: { cwd: string; env: Readonly<Record<string, string>> },
): (ShLine & { text: string }) | { code: number; message: string } {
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
  const bash: BashStart = {
    path,
    login: login && profiles,
    locale: /utf-?8/iu.test(env.LC_ALL || env.LC_CTYPE || env.LANG || '') ? 'utf8' : 'C',
  };
  const [input, ...args] = argv.slice(offset + Number(argv[offset] === '-'));
  if (command) {
    if (input === undefined)
      return { code: 2, message: `${name}: -c: option requires an argument\n` };
    return { text: input, zero: args[0] ?? name, params: args.slice(1), options: flags, bash };
  }
  if (input === undefined) throw new NotImplementedError('child_process.bash.invocation', 'stdin');
  // bash opens the operand first, then searches PATH for a bare name. Only BASH_SOURCE follows it.
  let file = input;
  let found = reach(fs, cwd, file);
  if (found.kind === 'missing' && found.code === 'ENOENT' && !file.includes('/')) {
    for (const candidate of spellings(file, env.PATH ?? '')) {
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
    return { code: found.code === 'ENOENT' ? 127 : 126, message: `${name}: ${input}: ${reason}\n` };
  }
  if (found.kind !== 'file') return { code: 126, message: `${file}: ${file}: Is a directory\n` };
  const text = shText(file, fs.readFileBytesSync(found.path));
  return { text, zero: input, params: args, options: flags, bash: { ...bash, file } };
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
  /^(?:UID|EUID|HOSTNAME|OSTYPE|MACHTYPE|HOSTTYPE|GROUPS|DIRSTACK|BASH_ARGV0|BASH_EXECUTION_STRING|_)$/u;
export interface BashRead {
  readonly locale: BashStart['locale'];
  readonly known: Set<string>;
}

export function checkBashVariable(name: string, { known }: BashRead): void {
  if (dynamic.test(name) || (initial.test(name) && !known.has(name)))
    throw new NotImplementedError('shell.special-parameter', name);
}

export function shellLevel(value = ''): string {
  const n = /^[+-]?\d+$/u.test(value.trim()) ? Number(value) : 0;
  return String(n >= 999 || !Number.isSafeInteger(n) ? 1 : Math.max(0, n + 1));
}
