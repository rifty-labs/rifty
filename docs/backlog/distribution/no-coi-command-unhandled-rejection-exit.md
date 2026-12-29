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

A declared gap (`NotImplementedError`) thrown at the top level or from a callback: the report is on stderr, the
run is `failed`, `exitCode` null, `error` the structured gap (Node, which has no gap there, runs on).
Decided 2026-12-27: it stays so, not status 1: the embedder must tell a gap of rifty from the program's own
failure (`tests/no-coi/no-coi-agent-sdk.spec.ts`, `no-coi-project-command.ts` `terminalExitCode`).
The Worker is replaced and what the program itself wrote is lost, in memory and on OPFS: a new file is gone, an
overwritten one has its old bytes (2026-12-28, Chromium, 3 runs a cell, all equal; an uncaught gap at the top level,
in a tick, a timer, a rejection; a refused `spawn` nobody listens to). Files from before the command stay. The
realm is alive and knows, yet `runNoCoiProjectCommand` returns before its `flush()` where `requiresTermination`
is set. The `retire` path (a terminal beside a pending import) flushes, snapshots and then replaces; a gap that
ended the program at a terminal could take it. The user decides. Any other error keeps the writes.

A callback `runtime.eval` left behind that throws while a command's shell waits hangs the command (2026-12-28, 6 of
6, memory and OPFS; main a80d05aca0 too, before #1726 the command failed loudly). In the eval: `const fs =
require('fs'); const t = setInterval(() => { if (!fs.existsSync('/p/trigger')) return; clearInterval(t);
process.nextTick(() => { throw Error('left') }) }, 0)`; then `project.run('echo a > trigger; sleep 0.4; echo done')`.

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
