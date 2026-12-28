---
area: distribution
status: draft
title: Settle the remaining no-COI in-process terminals as Node exits, not realm replacement or crash
created: 2026-09-11
why: A no-COI command or runBin whose guest ends by a no-listener throw or an eval fatal reports failed/crash with the realm replaced, where real Node prints and exits with a status
user_story: As an embedder running agent commands, I want `node -e "Promise.reject(…)"` or a no-listener timer throw to report Node's status with known effects, but today the realm is replaced (or the toolchain Worker crashes) and the status is lost.
sources: [docs/adr/runtime-js/0445-dispatch-node-process-lifecycle-events-before-terminal-handling.md, docs/adr/distribution/0418-no-coi-project-files-and-invocation-commands.md, docs/adr/distribution/0423-keep-no-coi-invocation-settlement-generic.md, docs/adr/runtime-js/0445-dispatch-node-process-lifecycle-events-before-terminal-handling.md]
code: [packages/workbench/src/workers/no-coi-project-command.ts, packages/runtime-js/src/builtins/next-tick.ts, packages/workbench/src/workers/no-coi-toolchain-worker.ts, packages/runtime-js/src/internal/event-loop-keepalive.ts]
---

## Context

2026-11-23 — user, asked by the manager «no-COI: команда с uncaught-ошибкой из
колбэка теряет код выхода и stderr. Оставить в backlog или отдельная починка
после этапа?»: «оставить в backlog». Owner: runtime-js with workbench (no-COI
invocation settlement); trigger: an embedder or agent report of a lost status,
or the next change to the no-COI realm trap.

Since ADR-0445's 2026-09-25 note the drain settles with the process's first
terminal. A no-COI project command maps it to Node's status, clears the
invocation's timers and keeps the realm; runBin ends with a natural `exit()`.
Both end the invocation at every terminal: its timers cleared, its
process/stdio listeners retired (`no-coi-invocation-scope.ts`).
Carrier: `tests/no-coi/no-coi-process-exit-status.spec.ts` (live Node
v24.16.0 oracle): listener throw 7, `exit(n)` in handlers, file-entry fatal
rejection 1, natural `exitCode`, on both hosts.

Still not Node's status (probe 2026-09-25, `sandbox.project().run` / `runBin`),
all loud:

- No-listener uncaught throw (`setTimeout(() => { throw … })`, or a microtask an `'exit'` listener queued; a file, `-e`, a program on stdin, ES module source alike): ADR-0445 rule
  3 keeps the realm's default report, so the toolchain Worker crashes —
  command `failed`, `Worker crashed: Uncaught Error: …`, replaced; runBin
  rejects. Node: stderr + 1. Measured 2026-11-23 on PR #421's tree (same as
  main): `setTimeout(() => { throw new Error('x') }, 0)` → `status: 'failed'`,
  `exitCode: null`, stdout kept, stderr '', `error: { code: 'WORKER_CRASHED',
  message: 'Worker crashed: Uncaught Error: x' }`, toolchain Worker `replaced`,
  the sandbox's next command runs, without the program's last writes (§What the replaced Worker loses). PR #421 had closed it for the project
  command with a realm-trap fatal terminal; that change was rolled back with
  the browser-process lifecycle after it broke ADR-0340 twice (a canceled global
  error became terminal — review rounds 3 and 4; ADR-0445 2026-11-23 rollback
  line; `runtime-js/browser-host-realm-uncaught-fatal-report`). Carrier rows
  `throw-from-timer`, `fatal-with-queued-*`, `rethrow-after-import`,
  `listener-rethrows-from-later-timer` pin the SDK's stderr '' and `exitCode` null.
  Closed for a project command 2026-12-28 (#1871): a throw on a `process.nextTick` tick, so also a
  missing executable without an `'error'` listener and a `zlib.gzip` callback (#828): stderr + 1, the
  Worker and the writes stay. With the entry suspended at a top-level await the Worker
  still crashes, as main: ended in place, it could resume and write over the next command's files
  (`runtime-js/no-coi-suspended-evaluation-holds`). `runBin` and `runtime.eval` keep the crash.
- An unhandled rejection's or a tick's stack is not printed where the program replaced or corked
  `process.stderr.write`: status 1, empty stderr; Node prints it (measured 2026-12-28; a top-level
  throw's is printed past a replaced `write`, not past `cork()`).
- A descriptor a dead program left open reads in the next command of the same Worker (Node: `EBADF`).
- An unhandled rejection of `runtime.eval` leaves the process ended: later evals' ticks, timers and I/O
  never run until the next command (measured 2026-12-28, main and #1871).
- `node -e` (and, since 2026-12-23, a script on stdin: `echo … | node`) fatal rejection or throw: the eval lifecycle rejects the drain
  with its projected error (not an exit signal) → `failed`, empty stderr,
  replaced. Node: stderr + 1.
- A terminal while an import, a fetch or a request is open: status n and the files, as Node,
  since 2026-12-24; the realm is replaced after the command, and a second `node` in the same line
  throws `no-coi.nodeAfterLiveExit`.

Re-observed 2026-11-25 (main dfad6553e, `tests/no-coi/zlib-scenario.spec.ts`, the node:zlib
goal's carrier; in each step Node v24.16.0 runs green, and an uncaught throw in Node — sync or
from a timer — prints it on stderr and exits 1, measured with `node -e` the same day). These hit the
declared-gap fork below. An exceljs archiver queue task throwing `NotImplementedError` (zlib.DeflateRaw)
→ `failed`, exitCode null, no error line on stderr, `Worker crashed: Uncaught NotImplementedError: …`
[WORKER_CRASHED]. A `NotImplementedError` thrown at a file entry's top level (`zlib.createDeflate`,
`deflateSync`, `gunzipSync`, `unzip`, `crc32`) or from a bluebird/ws callback → `failed`, exitCode
null, the error line on stderr, error = the structured gap. A `TypeError` at the top level
(`zlib.Inflate.call(this)`) → `exited` 1, Node's status for such a throw.

Re-observed 2026-11-12 (proof @ 8a4a612ed in
`/Users/vanilla-wave/ai/euphotic/proofs/2026-11-12-no-coi-office-docs`, file
`sandbox-out/runtime-observed.json`):
`node probe-words.cjs` with word-extractor@1.0.4 `.docx` (the `.doc` command
fails the same way) → yauzl callback → `zlib.createInflateRaw` ceiling
→ `failed`, exitCode null, stderr `''`, replaced, error `{name: 'Error', code:
'WORKER_CRASHED', message: 'Worker crashed: Uncaught NotImplementedError: …'}`;
Node: exit 1 + stack. The throw path drops the declared gap (no
`NotImplementedError` name/`feature`); the rejection path keeps it
(`tests/no-coi/no-coi-agent-sdk.spec.ts:155`). Open fork for a declared-gap
throw: the SDK contract `failed` + structured gap (that spec;
`no-coi-project-command.ts:49` `terminalExitCode` null for a `declaredGapCause`)
or Node's status 1? Carrier: a synthetic no-listener
callback throw (setImmediate / fs cb / stream `'data'`) in
`no-coi-process-exit-status.spec.ts` commandCases — not word-extractor, whose
ceiling may lift.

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

## What the replaced Worker loses

Measured 2026-12-28 in Chromium (no Service Worker, 3 runs a cell, all equal; main 6b65f4ab06, #1871):
the program writes a new file and overwrites an old one with `writeFileSync`, then fails; the next
command reads both. Lost = `No such file or directory` and the old bytes. The result says so:
`effects` unknown, `worker: 'replaced'`. Files from before the command stay.

| The program ends with | main, memory | main, OPFS | #1871, memory | #1871, OPFS |
| --- | --- | --- | --- | --- |
| a `nextTick` throw; a missing command without an `'error'` listener | lost | lost | kept | kept |
| the same while the entry is suspended at a top-level await | lost | lost | lost | lost |
| an unhandled rejection; a top-level throw | kept | kept | kept | kept |
| a `setTimeout(0)` throw; an `fs.readFile` callback's; a `queueMicrotask` job's | lost | lost | lost | lost |
| a `setTimeout` throw 700 ms after the writes | lost | kept | lost | kept |
| an uncaught `NotImplementedError` (top level, rejection, tick, timer); a refused `spawn` without a Service Worker or an `'error'` listener | lost | lost | lost | lost |

A declared gap's replacement is controlled: the realm is alive and knows. `runNoCoiProjectCommand`
returns before its `flush()` where `requiresTermination` is set, and the owner sends no activation
state, so nothing carries the writes over. The `retire` path (a terminal beside a pending import, a
Stop the program outlives) already flushes, snapshots and then replaces. A gap that ended the program
at a terminal could take it, with effects as flushed. The `unknown` is ADR-0418 §5's: written for a
Worker killed from the page after Stop, where nobody can answer; a gap took the same result. Not for
a drain that failed otherwise: its program may still write.
Possible next step, same decision: a tick's error at a suspended top-level await could take `retire`
too, if the rest of the line does not run (flush, snapshot, replace).

## Options or Next

- Timers and callbacks (2026-12-28, user asked; not to be fixed before the answer): #1871's way fits
  where rifty itself calls the guest (timers, `node-callback.ts`), a few lines at that call: dispatch,
  then `terminateFatal` while a command's program runs. The error never becomes a global one, so
  ADR-0340 is not touched. Not for `queueMicrotask` and promise jobs: the browser calls those.
- Throw: in the toolchain realm, run the fatal terminal for a no-listener
  throw (stderr + exit 1) instead of the default report, as a rejection does.
  Tried in PR #421 at the realm trap and rolled back: run in the trap or after
  it, it made a global error another listener cancels terminal (ADR-0340;
  `runtime-js/browser-host-realm-uncaught-fatal-report` records why each
  interception failed). A fix decides from the event's own cancel flag after
  the dispatch.
- Eval: map the eval lifecycle's projected fatal to stderr + exit 1 through
  its existing `terminateUnhandled`.
- Live handles: a host-owned retirement of ports/imports/fetches, or a
  terminal-aware result (`exited`, status, `requiresTermination`) that keeps
  the status while replacing the realm. A runBin that exits has it: its ports
  close, an open bind or request retires the realm. One that rejects keeps the
  realm for its unsaved files. Seen 2026-12-25: a bin that throws with a request
  open holds the next `project.run` until a Stop (main: a left port too), and
  `process.exit(40)` in that response's `'close'` is the next bin's status.
- A child's uncaught error goes to its parent by two ways, the browser's report through the owner and its
  own exit frame. When the first wins, a throw in a job of an `'exit'` listener that set
  `process.exitCode = 4` ends the child with 1 (Node v24.16.0: 4), with the browser's text on stderr.

## Reversibility

REVERSIBLE — invocation settlement policy inside the existing owners.
