---
area: runtime-js
status: draft
title: "What a no-COI SDK command left open closes at its end"
created: 2026-12-24
why: "Descriptors a program leaves open at its end stay in the sandbox's realm: the next command can use them by number, and an unlinked file's bytes stay in memory until the sandbox ends"
sources: [docs/adr/vfs/0645-an-open-file-in-fssync-is-the-file-not-its-path.md, docs/adr/runtime-js/0445-dispatch-node-process-lifecycle-events-before-terminal-handling.md]
code: [packages/workbench/src/workers/no-coi-invocation-scope.ts, packages/runtime-js/src/builtins/fs-fd.ts]
---

## Context

Found in the review of PR #1223, no-COI SDK in Chromium. `sandbox.project().run('node …')` runs in the sandbox's own realm; the
end of the invocation retires timers, listeners and children, not `fdTable`. A program that opens a file, unlinks it, writes
50 MB and ends, run three times, then one that calls `fstat` and `read` on 3 to 1999: Node finds none, rifty 3 files and 150 MB.
Before #1223 the numbers leaked too, but held a path, not bytes.

Three moments tried in the review and left out, each wrong for a program:

| Closed | What broke |
|---|---|
| at the end of the invocation, what it opened | promise jobs queued by an `'exit'` listener lost their last write (Node and main: `start+end`) |
| all, when the next process starts | the same with a longer chain and `a && b`; a file held by `runtime.eval` closed under it (`EBADF`; a stream ended the Worker) |
| all, when the next command starts | the `runtime.eval` files |

Not tried: at the command's end, after one host turn, what was opened since its start (an eval is refused while a project command
runs; not checked for `run-bin`). A resident (`startBin`) starts with what the command before it left.

## Acceptance

In the no-COI SDK in Chromium: the program above leaves nothing to the next command, to `runBin` and to a resident; a write by
40 chained promise jobs after `'exit'` lands, alone and in `a && b`; an fd, a `FileHandle` and a stream held by `runtime.eval`
work after a command.
