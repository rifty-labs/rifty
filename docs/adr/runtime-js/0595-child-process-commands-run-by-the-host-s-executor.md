# ADR 0595: child_process commands run by the host's executor

Status: Proposed
Date: 2026-12

> TL;DR: runtime-js owns a per-realm seam, `installChildCommandExecutor`; a host installs the shell's
> executor (`@riftydev/shell/child-commands`), which finds a non-`node` command as `execvp` does,
> runs `sh` as the rifty shell and a file by its `#!` line. No executor → every non-`node` command is
> Node's ENOENT.

## Context

`child_process` started only `node`. Any other command fell to a same-realm script runner: exit 127 and
a `spawn <cmd> ENOENT` stderr line, no `'error'` (execa hung; `@npmcli/promise-spawn`-style callers
branch on `error.code`). Script runners (npm, pnpm) start `sh -c '<script>'` with `.bin` dirs on `PATH`;
`exec`/`shell: true` are `/bin/sh -c` in Node. runtime-js cannot import the shell (layers).

## Decision

1. **Seam.** `installChildCommandExecutor(executor | null)` stores the executor in a
   `Symbol.for('rifty.runtime-js.child-command-executor.v1')` slot (one per realm, every bundle copy
   reads it). `lookup(file, args, {cwd, env})` is synchronous and returns a program, `ENOENT`/`EACCES`,
   or a named refusal. Types are structural; the shell does not import runtime-js.
2. **Executor** (`packages/shell/src/child-commands.ts`). `execvp`: a name with `/` as is; a bare name over
   the env's `PATH`, `/bin:/usr/bin` when unset; a directory is remembered as EACCES and the search goes on.
   `/bin/sh`, `/usr/bin/sh` are the rifty shell, `sh -c <line>` only. A file runs by its `#!` line through
   `executable-file.ts`, which the typed shell uses too, so a typed name and `spawn` cannot disagree on what
   a file is. The typed shell also searches `PATH`, before its upward `node_modules/.bin`. A command of
   the shell (`git`, `ls`, `cat`) in a program dir runs as a program: its argv literal, no sh between.
   Such git processes, the terminal's and the Source Control panel share a repository, so whoever
   writes it does so in its turn, a Web Lock (`repository-lock.ts`, the one way in). Not the owner's
   mutation guard: it orders single calls, a child's verb is many. Not git's `.git/index.lock`: a
   realm ends without a chance to remove the file, and the owner would publish it as a project
   change. Nobody waits for the turn inside the owner's queue, the holder's writes go through it.
3. **Process shape.** A found program is a kernel same-realm process in the caller's realm, child of the
   caller. Its own children (`node`, the runtime's `ps`/`kill`) start through `io.spawn` under its pid, on
   the tier's normal `node` route, so killing `sh` ends its tree.
4. **Hosts.** Workbench node-entry bootstrap (COI guest Workers), the no-COI toolchain Worker (owner and
   child), the parity harness. The `Shell` loads on the first `sh` (`import('./shell.ts')`); its lifecycle
   error class moved out so a static use does not pull it eagerly. Measured (vite, es, minified): node
   Worker eager 1,387,449 → 1,396,458 B; no-COI toolchain Worker 1,576,613 → 1,584,461 B; the shell chunk
   (~595 KB, with git) loads on first use.
5. **Node argv.** One classifier (`runtime-js/src/node-cli-invocation.ts`) for the terminal and `spawn`.
   2026-12-23: over Node's option table, `fork` and sh `exec` included (ADR-0632).
6. **Sync forms** use the same lookup and the same starts, in the realm that answers the blocked
   caller's ring (below).

## Consequences

- `sh -c`, `exec`, `shell: true`, `PATH` bins, `#!` files run; a missing command is Node's error and every
  stdio pipe ends then closes (execa 5 settles).
- Declared, not Node: no executable bit; any absolute `…/node` is node; `sh` has no positional parameters
  (script files refused); `bash` is ENOENT; the terminal's builtin `npm` is not on `PATH`; stdin through
  `sh` is never a TTY.
- Isolate guest: `child_process` stays a whole-module ceiling (ADR-0557).

## Synchronous launch (COI)

- `spawnSync` is one ring conversation; `execFileSync` and `execSync` check its result, as in Node's
  own layering. `input` goes up in ring-sized parts, the request starts the child, each reply is a
  frame of output, the last holds pid, status, signal and error. One method, one handler
  (`ipc/exec-sync-handler.ts`): the forms differ only in the guest.
- The answering realm (the Workbench owner, or the program that started the caller) runs the
  command as its own asynchronous launch would: same executor, same Workers, `ppid` the caller's.
  The owner starts each Worker through its package admission and gives the shell its mutation guard.
- Inherited fd 1 and 2: frames come back as output arrives and the caller writes them to its own
  descriptors, so order and redirects are the caller's. Inherited fd 0: the caller cannot read while
  it waits, so its `WorkerInput` is lent to the child (`borrowWorkerInput`) and returned at the end
  with what the child did not take.
- `timeout` and `maxBuffer` are counted where the output arrives: the caller cannot run a timer.
- Rejected: the caller's Worker as the child's host (it is blocked, a nested Worker cannot report to
  it); a second route for inherited Node programs (what shipped first: a child on the caller's
  physical descriptors. Two mechanisms for one call, and `sh -c`, git and `input` had neither).
- Price of one call, medians on a production build of the prototype: `node` 549 ms, `git` 7 ms, `sh -c echo` 2 ms,
  `sh -c node` 547 ms; the asynchronous launch of the same: 590, 9, 8, 773.
