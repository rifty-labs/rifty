/** The shell's own commands (builtins.ts), apart so a lookup reads the names without loading them. */
export const CORE_COMMAND_NAMES = [
  'pwd',
  'cd',
  'echo',
  'ls',
  'cat',
  'mkdir',
  'chmod',
  'rm',
  'env',
  'find',
  'grep',
  'git',
  'which',
  'clear',
  'touch',
  'head',
  'help',
  'jobs',
  'tail',
  'sort',
  'uniq',
  'wc',
  'basename',
  'dirname',
  'realpath',
  'seq',
  'sleep',
  'timeout',
  'true',
  'false',
  'printf',
  'cp',
  'mv',
  'readlink',
  'sed',
  'uname',
  'xargs',
  'pgrep',
  'pkill',
  'kill',
  'npx',
] as const;

/** The shell's alone: no program file on a POSIX machine. */
export const BUILTIN_ONLY: ReadonlySet<string> = new Set(['cd', 'help', 'jobs']);
/** The ones it has as program files (`/bin`, `/usr/bin`). */
export const SHELL_RUN_PROGRAM_NAMES: ReadonlySet<string> = new Set(
  CORE_COMMAND_NAMES.filter((name) => !BUILTIN_ONLY.has(name)),
);

/**
 * The commands `/bin/sh` (dash) runs as builtins whatever `PATH` holds
 * (measured: dash `type` on Linux).
 */
export const DASH_BUILTIN_NAMES: ReadonlySet<string> = new Set([
  'cd',
  'echo',
  'false',
  'jobs',
  'kill',
  'printf',
  'pwd',
  'true',
]);

/** A line's own commands that read or change the shell (line-builtins.ts). */
export const LINE_BUILTIN_NAMES: ReadonlySet<string> = new Set(
  '. : [ break command continue eval exec exit export jobs kill local read return set shift source test trap unset wait'.split(
    ' ',
  ),
);
/** Those of them `help` lists and Tab completes. */
export const JOB_COMMAND_NAMES = ['jobs', 'kill', 'wait'] as const;
/** `source` is a program to dash. */
export const isLineBuiltin = (name: string, bash: boolean): boolean =>
  LINE_BUILTIN_NAMES.has(name) && (bash || name !== 'source');

/**
 * POSIX shell builtins this shell lacks: a named refusal, never `command not found` (127 would
 * read as a missing program, and `a && b || c` would branch on it).
 */
export const MISSING_BUILTIN_NAMES: ReadonlySet<string> = new Set(
  'alias getopts hash readonly times type ulimit umask unalias'.split(' '),
);

/** Bash's own on top, missing on a typed line only: to dash they are programs. */
const MISSING_BASH_BUILTIN_NAMES: ReadonlySet<string> = new Set(
  'bg bind builtin caller compgen complete compopt declare dirs disown enable fc fg history let logout mapfile popd pushd readarray shopt suspend typeset'.split(
    ' ',
  ),
);
/** bash starts a program for these words, `command` before its name or not. */
export function runsProgram(words: readonly string[]): boolean {
  let at = 0;
  while (words[at] === 'command') {
    at++;
    while (words[at] === '-p') at++;
    if (words[at] === '--') at++;
    else if (words[at]?.startsWith('-')) return false;
  }
  const name = words[at];
  if (name === undefined) return false;
  return !(
    (DASH_SH_BUILTINS.has(name) && name !== 'chdir') ||
    name === 'source' ||
    name === 'help' ||
    MISSING_BASH_BUILTIN_NAMES.has(name)
  );
}
/** They start a `timeout`, by `env` or not: it passes signals on, and which it catches it does not tell. */
export function startsTimeout(words: readonly string[]): boolean {
  let at = 0;
  while (/^(?:command|(?:.*\/)?env|-.*|\w+=.*)$/su.test(words[at] ?? ''))
    at += /^-[uC]$/u.test(words[at]!) ? 2 : 1;
  return /^(?:.*\/)?timeout$/u.test(words[at] ?? '');
}
export const isMissingBuiltin = (name: string, bash: boolean): boolean =>
  MISSING_BUILTIN_NAMES.has(name) || (bash && MISSING_BASH_BUILTIN_NAMES.has(name));

/** dash 0.5.12's builtins: `command -v` prints the name (measured). */
export const DASH_SH_BUILTINS: ReadonlySet<string> = new Set(
  '. : [ alias bg break cd chdir command continue echo eval exec exit export false fg getopts hash jobs kill local printf pwd read readonly return set shift test times trap true type ulimit umask unalias unset wait'.split(
    ' ',
  ),
);

/** dash's special builtins (a line's): their assignments stay, a failed redirect ends the shell. */
export const SPECIAL = new Set(
  '. : break continue eval exec exit export local return set shift trap unset'.split(' '),
);
