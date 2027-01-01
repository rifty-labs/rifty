// TODO(backlog: shell/command-file-layout) — one builtin per file under commands/<cmd>.ts; this barrel only registers them.
/**
 * Built-in command registration barrel.
 *
 * Each builtin lives in its own `commands/<cmd>.ts` module (Q-2026-06-07-407);
 * this file imports them and maps argv-0 → {@link ShellCommand}.
 *
 * `which` is a factory: it receives the shell resolver's live result without a
 * reverse import (mirrors `cd`'s `setCwd`).
 *
 * File ops use `ctx.fileSystem`, falling back to the ambient VFS sync mirror.
 */

import { CORE_COMMAND_NAMES } from './command-names.ts';
import { basename } from './commands/basename.ts';
import { cat } from './commands/cat.ts';
import { cd } from './commands/cd.ts';
import { clear } from './commands/clear.ts';
import { cp } from './commands/cp.ts';
import { dirname } from './commands/dirname.ts';
import { echo } from './commands/echo.ts';
import { grep } from './commands/grep.ts';
import { head } from './commands/head.ts';
import { ls } from './commands/ls.ts';
import { mkdir } from './commands/mkdir.ts';
import { mv } from './commands/mv.ts';
import { printf } from './commands/printf.ts';
import { pwd } from './commands/pwd.ts';
import { readlink } from './commands/readlink.ts';
import { realpath } from './commands/realpath.ts';
import { rm } from './commands/rm.ts';
import { sed } from './commands/sed.ts';
import { seq } from './commands/seq.ts';
import { sleep } from './commands/sleep.ts';
import { tail } from './commands/tail.ts';
import { touch } from './commands/touch.ts';
import { falseCmd, trueCmd } from './commands/true-false.ts';
import { uname } from './commands/uname.ts';
import { wc } from './commands/wc.ts';
import { which } from './commands/which.ts';
import { lazyCommand } from './interruptible.ts';
import type { ShellCommand } from './types.ts';

export function coreCommandNames(): string[] {
  return [...CORE_COMMAND_NAMES].sort();
}

export function builtinCommands(
  cwd: Parameters<typeof cd>[0],
  bash: boolean,
  resolveCommand: Parameters<typeof which>[0],
  listRegisteredCommandNames: () => readonly string[],
): Record<string, ShellCommand> {
  return {
    pwd: pwd(bash),
    cd: cd(cwd, bash),
    echo,
    ls,
    cat,
    mkdir,
    chmod: lazyCommand(async () => (await import('./commands/chmod.ts')).chmod),
    rm,
    grep,
    which: which(resolveCommand),
    clear,
    touch,
    head,
    help: lazyCommand(async () =>
      (await import('./commands/help.ts')).help(listRegisteredCommandNames),
    ),
    tail,
    sort: lazyCommand(async () => (await import('./commands/sort.ts')).sort),
    uniq: lazyCommand(async () => (await import('./commands/uniq.ts')).uniq),
    wc,
    basename,
    dirname,
    readlink: readlink(resolveCommand),
    mktemp: lazyCommand(async () => (await import('./commands/mktemp.ts')).mktemp),
    tr: lazyCommand(async () => (await import('./commands/tr.ts')).tr),
    cut: lazyCommand(async () => (await import('./commands/cut.ts')).cut),
    date: lazyCommand(async () => (await import('./commands/date.ts')).date),
    ln: lazyCommand(async () => (await import('./commands/ln.ts')).ln),
    nproc: lazyCommand(async () => (await import('./commands/nproc.ts')).nproc),
    realpath,
    seq,
    sleep,
    true: trueCmd,
    false: falseCmd,
    printf,
    cp,
    mv,
    sed,
    uname,
  };
}
