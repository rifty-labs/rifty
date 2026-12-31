---
area: distribution
status: draft
title: Settle the remaining no-COI in-process terminals as Node exits
created: 2026-09-11
why: "A no-COI command that ends beside a live handle replaces its realm, and runBin leaves its handles and terminal state behind"
user_story: "As an embedder running agent commands, I want every command's end to be a process's end, with nothing of it left in the realm the next one runs in."
sources: [docs/adr/runtime-js/0445-dispatch-node-process-lifecycle-events-before-terminal-handling.md, docs/adr/distribution/0418-no-coi-project-files-and-invocation-commands.md, docs/adr/distribution/0423-keep-no-coi-invocation-settlement-generic.md, docs/adr/runtime-js/0445-dispatch-node-process-lifecycle-events-before-terminal-handling.md]
code: [packages/workbench/src/workers/no-coi-project-command.ts, packages/workbench/src/workers/no-coi-toolchain-worker.ts, packages/runtime-js/src/internal/event-loop-keepalive.ts]
---

## Context

2026-12-26 (ADR-0445): an uncaught error of any origin (a file, `-e`, stdin, `runBin`) prints Node's report,
ends with its status and keeps the realm; what is left is below.

Since ADR-0445's 2026-09-25 note the drain settles with the process's first
terminal. A no-COI project command maps it to Node's status, clears the
invocation's timers and keeps the realm; runBin ends with a natural `exit()`.
Both end the invocation at every terminal: its timers cleared, its
process/stdio listeners retired (`no-coi-invocation-scope.ts`).
Carrier: `tests/no-coi/no-coi-process-exit-status.spec.ts` (live Node
v24.16.0 oracle): listener throw 7, `exit(n)` in handlers, file-entry fatal
rejection 1, natural `exitCode`, on both hosts.

Still not Node's:

- A terminal while an import, a fetch or a request is open: status n and the files, as Node,
  since 2026-12-24; the realm is replaced after the command, and a second `node` in the same line
  throws `no-coi.nodeAfterLiveExit`.

A declared gap that ends a program (`no-coi-project-command.ts` `cutLineAtGap`; 2026-12-29, #2010 review):

- In an install script of an optional package it undoes the whole `npm install`: no `node_modules`, no lock (npm drops
  that package and keeps the rest). The command says `failed`; the next install starts clean.
- By reading, no trigger known: a throw of `activationSnapshot` after the command (memory, a huge project) answers with
  an error but neither replaces nor frees the Worker, so later operations are refused as busy. Every retired command.

A callback `runtime.eval` left behind that throws while a command's shell waits hangs the command (2026-12-28, 6 of
6, memory and OPFS; main a80d05aca0 too, before #1726 the command failed loudly). In the eval: `const fs =
require('fs'); const t = setInterval(() => { if (!fs.existsSync('/p/trigger')) return; clearInterval(t);
process.nextTick(() => { throw Error('left') }) }, 0)`; then `project.run('echo a > trigger; sleep 0.4; echo done')`.

Where the page has an `uncaughtException` or `unhandledRejection` listener (`runtime.eval`), a command that fails with one
gets that listener's outcome, not Node's report and 1 (2026-12-31, main too, PR #2160 review). Hiding the listener from the
command makes the page's own async error end the command instead: the error's owner has to go with its async chain.
The same for a signal a process sends itself: the page's SIGINT listener takes the command's `process.kill(process.pid, 'SIGINT')`
(Node: 130); hidden, the page's own `kill` ends the command.

Not loud: runBin keeps such a handle (ADR-0423 retains live refcounts), so its
callbacks run after runBin returned, in the reused realm; Node's process is
gone. Sibling in-process owners without a natural `exit()`: the Node-hosted
execSync substitutes (`packages/runtime-js/src/ipc/in-process-node-entry-runner.ts`,
parity `run-in-rifty.ts` `runChildSync`) read `exitCode` and emit no `'exit'`,
so an `'exit'` listener's `exitCode`/`exit(n)` is ignored there.

2026-12-17 — On the next invocation-lifetime change, decide when the reused
Worker should clear `runBin`'s terminal state. Unlike project commands,
`runInstalledBin` in `no-coi-owner-core.ts` resets it on entry only.
In Chromium 148 on 06b788dc1, run a bin setting `process.exitCode = 0`,
then apply a gzip snapshot in that Worker. After all 3,436 bytes arrived,
`process._exiting` was still true and one submitted I/O operation remained pending.
Host decompression now bypasses guest scheduling
(`tests/no-coi/no-coi-snapshot-application.spec.ts`). Any change to the
reset point must keep the exited guest's callbacks from running.

## Options or Next

- Live handles: a host-owned retirement of ports/imports/fetches, or a
  terminal-aware result (`exited`, status, `requiresTermination`) that keeps
  the status while replacing the realm. A runBin that exits has it: its ports
  close, an open bind or request retires the realm. One that rejects keeps the
  realm for its unsaved files. Seen 2026-12-25: a bin that throws with a request
  open holds the next `project.run` until a Stop (main: a left port too), and
  `process.exit(40)` in that response's `'close'` is the next bin's status.

## Reversibility

REVERSIBLE — invocation settlement policy inside the existing owners.
