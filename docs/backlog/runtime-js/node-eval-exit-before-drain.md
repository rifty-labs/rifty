---
area: runtime-js
status: draft
title: "`node -e`/`-p`: an `exit()` before the loop's drain keeps its status when a report or a print goes wrong"
created: 2027-01-01
why: "An `exit()` in a microtask or a tick right after the script ends with 1, or never, where Node ends with its status"
sources: [docs/adr/runtime-js/0445-dispatch-node-process-lifecycle-events-before-terminal-handling.md, docs/public/compat/process.md]
code: [packages/runtime-js/src/internal/event-loop-keepalive.ts, packages/runtime-js/src/builtins/process-lifecycle-events.ts]
---

## Context

PR #2301 review (B27), 2027-01-01. Node v24.16.0, linux-x64; rifty: parity runner `node-cli-eval` (the eval on a kernel
Worker in Node), main `4622f9a03d` and the B27 fix alike. `BOOM` = `throw new Error("x")`.

| program | Node | rifty |
|---|---|---|
| `-p 'console.log=()=>{BOOM};queueMicrotask(()=>process.exit(0));42'`; the same in `process.nextTick` | 0, the report | 1, the report |
| `-e 'queueMicrotask(()=>{throw Object.defineProperty(new Error("x"),"stack",{get(){process.exit(3)}})})'` | 3, no report | never ends; so with a `message` getter and with `Error.prepareStackTrace` |
| the same, the getter `try{process.exit(3)}catch{} return "S"` | 3, no report | 1, `[S]` |

Row 1 is declared in parity `process/eval-exit-print-throws`. Its report lacks the program's frame that called `exit()`
unless `Error.stackTraceLimit` is raised: rifty's own frames between take the default 10
(`isolate-error-stack-runtime-frames`). In a timer (the drain runs) rows 2 and 3 are Node's; row 1 is 1 there too.

Cause of row 2: a fatal has begun, so `#terminate`'s guard (`sealsExplicitExit`) throws the getter's exit signal ahead of
`requestExit`; `completeFatal` passes that signal on and nobody sends the exit. Without `sealOutput` the exit goes out with 3.
Trigger: a program that calls `exit()` so, or the next change to the eval terminal.

Dedup: `node-eval-queued-exit-overrides-pending-fatal` (an exit queued beside a fatal, in the drain),
`node-eval-stack-getter-reads` (how many reads), `fatal-report-prepare-stack-trace-moment` (`exitCode` of a hook).

## Challenge

challenge: 2027-01-01 — finding capture; no premise critic (README §Challenge)
