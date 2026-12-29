/** Non-interactive bash. The program name, $0 and the executable it found are independent. */
import { NotImplementedError } from '@riftydev/io/internal/primitives';
import type { FsSync } from '@riftydev/vfs';
import { type Flag, SET_LETTERS, SET_NAMES, setLetters } from './builtin-options.ts';
import type { Source } from './script-tree.ts';
import type { ShLine } from './sh-invocation.ts';
import { shText } from './sh-open.ts';

export interface BashStart {
  readonly path: string;
  readonly login: boolean;
  readonly locale: 'utf8' | 'C';
}

export function bashInvocation(
  argv: readonly string[],
  path: string,
  name: string,
  env: Readonly<Record<string, string>>,
): ShLine & { line: string | undefined } {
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
  if (!command)
    throw new NotImplementedError(
      'child_process.bash.invocation',
      argv[offset] === undefined ? 'stdin' : 'script file',
    );
  if (env.BASH_ENV !== undefined) throw new NotImplementedError('shell.BASH_ENV');
  const [line, zero = name, ...params] = argv.slice(offset + Number(argv[offset] === '-'));
  return {
    line,
    zero,
    params,
    options: flags,
    bash: {
      path,
      login: login && profiles,
      locale: /utf-?8/iu.test(env.LC_ALL || env.LC_CTYPE || env.LANG || '') ? 'utf8' : 'C',
    },
  };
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
