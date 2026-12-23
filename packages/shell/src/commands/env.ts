/**
 * `env [-i] [-u NAME]… [NAME=value]… [command [args]]` (GNU coreutils): run
 * `command` with the changed environment, found as env's `execvp` finds it on
 * that environment's `PATH`; with no command, print the environment. Any other
 * option is a named refusal.
 */

import { NotImplementedError } from '@riftydev/io';
import type { FsSync } from '@riftydev/vfs';
import { SHELL_RUN_PROGRAM_NAMES } from '../command-names.ts';
import {
  DEFAULT_PATH,
  envMissMessage,
  lacksInterpreter,
  programDirName,
} from '../executable-file.ts';
import { reach, spellings } from '../program-dirs.ts';
import { type FileExecutor, runFile } from '../sh-file.ts';
import type { CommandContext, ShellCommand } from '../types.ts';

export interface EnvPrograms {
  /** A host's own program (`node`, `ps` …): a file in each program dir, as the shell's. */
  readonly host: (name: string) => ShellCommand | undefined;
  /** This shell's program commands (`echo`, `ls` …): found in a program directory on `PATH`. */
  readonly shell: (name: string) => ShellCommand | undefined;
  readonly fileSystem: () => FsSync;
  readonly execBin?: FileExecutor;
  /** Starts this machine's `sh` on a file (`$0`, args). */
  readonly execSh?: FileExecutor;
  readonly assertCommand?: (name: string, args: readonly string[]) => void;
}

/** Builtins the shell lacks that a POSIX machine also has as program files (coreutils). */
const PROGRAM_FILE_BUILTINS = new Set(['test', '[']);

/** `execvp` found no program; `denied`: something there that does not run. */
export interface Miss {
  readonly denied: boolean;
}

/** What `execvp` of `who` (`env`, `xargs`) starts: shell-only builtins (`cd` …) are no programs. */
export function findProgram(
  programs: EnvPrograms,
  who: string,
  name: string,
  ctx: CommandContext,
): ShellCommand | Miss {
  const fs = programs.fileSystem();
  const file =
    (path: string, spelled: string): ShellCommand =>
    async (args, ctx) => {
      if (programs.execBin) {
        const node = programs.host('node') ?? programs.shell('node');
        const { execBin, execSh } = programs;
        const at = { path, spelled };
        return runFile(fs, execBin, execSh, node, name, at, args, ctx, !programs.shell('npx'));
      }
      ctx.stderr.write(`${who}: '${name}': no Node executor configured\n`);
      return 126;
    };
  // `sh` is this machine's sh where the shell has one (`execSh`).
  const program = (own: string): ShellCommand | undefined =>
    programs.host(own) ??
    (SHELL_RUN_PROGRAM_NAMES.has(own) || own === 'sh' ? programs.shell(own) : undefined);
  if (PROGRAM_FILE_BUILTINS.has(name)) {
    // `/usr/bin/test` exists on a POSIX machine: never a silent miss (shell.md).
    throw new NotImplementedError(
      'shell.builtin',
      `${who} ${name}: '${name}' is not implemented by rifty's sh, as a builtin or a program`,
    );
  }
  // In PATH order (a name with `/`: as is), each candidate walked as execve walks it.
  let denied = false;
  for (const spelled of spellings(name, ctx.env.PATH ?? DEFAULT_PATH)) {
    const reached = reach(fs, ctx.cwd, spelled);
    if (reached.kind === 'file') {
      if (name.includes('/') || !lacksInterpreter(fs, reached.path))
        return file(reached.path, spelled);
    } else if (reached.kind !== 'missing') {
      // execvp's EACCES: remembered, the search goes on; it shadows the dir's program.
      denied = true;
    } else if (reached.path) {
      const own = programs.host(reached.path) ?? program(programDirName(reached.path) ?? '');
      if (own) return (args, ctx) => own(args, { ...ctx, argv0: name });
    }
  }
  return { denied };
}

export function envCmd(programs: EnvPrograms): ShellCommand {
  return async (args, ctx) => {
    let env: Record<string, string> = { ...ctx.env };
    const unset = (name: string): boolean => {
      if (name === '' || name.includes('=')) {
        ctx.stderr.write(`env: cannot unset '${name}': Invalid argument\n`);
        return false;
      }
      delete env[name];
      return true;
    };
    let i = 0;
    for (; i < args.length; i++) {
      const arg = args[i]!;
      if (arg === '--') {
        i++;
        break;
      }
      if (arg === '-i' || arg === '-' || arg === '--ignore-environment') {
        env = {};
      } else if (arg === '-u' || arg === '--unset') {
        const name = args[++i];
        if (name === undefined) {
          ctx.stderr.write(`env: option requires an argument -- 'u'\n`);
          return 125;
        }
        if (!unset(name)) return 125;
      } else if (arg.startsWith('--unset=')) {
        if (!unset(arg.slice('--unset='.length))) return 125;
      } else if (/^-u./u.test(arg)) {
        if (!unset(arg.slice(2))) return 125;
      } else if (arg.startsWith('-')) {
        throw new NotImplementedError(
          'shell.env.option',
          `env ${arg}: rifty's env takes -i, -u NAME, NAME=value and a command only`,
        );
      } else {
        break;
      }
    }
    for (; i < args.length; i++) {
      const eq = args[i]!.indexOf('=');
      if (eq <= 0) break;
      env[args[i]!.slice(0, eq)] = args[i]!.slice(eq + 1);
    }
    const name = args[i];
    if (name === undefined) {
      for (const [k, v] of Object.entries(env)) ctx.stdout.write(`${k}=${v}\n`);
      return 0;
    }
    const rest = args.slice(i + 1);
    programs.assertCommand?.(name, rest);
    const program = findProgram(programs, 'env', name, { ...ctx, env });
    if (typeof program === 'function') return program(rest, { ...ctx, env });
    ctx.stderr.write(envMissMessage(name, program.denied, 'env'));
    return program.denied ? 126 : 127;
  };
}
