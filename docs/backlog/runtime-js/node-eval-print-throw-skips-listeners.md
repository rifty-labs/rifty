---
area: runtime-js
status: draft
title: "`node -p`: a print that throws is reported at once, past the `uncaughtException` and `'exit'` listeners"
created: 2027-01-02
why: "`node -p` whose print throws (a replaced `console.log`, a throwing `inspect.custom`): Node hands the throw to `uncaughtException` listeners and keeps an `'exit'` listener's status or error; rifty reports the print's error with status 1"
sources: [docs/backlog/runtime-js/reference/node-eval-print-throw-skips-listeners/p-print.case.ts, docs/backlog/runtime-js/reference/node-eval-print-throw-skips-listeners/output.txt, docs/public/compat/process.md]
code: [packages/runtime-js/src/builtins/node-entry.ts, packages/runtime-js/src/internal/event-loop-keepalive.ts, packages/runtime-js/src/builtins/process-lifecycle-events.ts]
---

## Context

Found by PR #2301's review (B27), 2027-01-01; re-run 2027-01-02 on main bbd24cd9be: parity runner
`node-cli-eval` (the eval on a kernel Worker in Node), one ad-hoc case, Node v24.16.0, linux-x64.
`LOG` = `console.log=()=>{throw new Error("log")};`, `ON` = `process.on("uncaughtException",e=>process.stderr.write("caught "+e.message+"\n"));`.

| `-p` program | Node | rifty |
|---|---|---|
| `ON` `LOG` `42` | `caught log` ×2, 0 | report `Error: log`, 1 |
| `ON` `LOG` `queueMicrotask(()=>{process.exit(3)});42`; the same in `setTimeout(…,1)` | `caught log` ×3, 3 | report `Error: log`, 1 |
| `process.on("exit",()=>{process.exitCode=9});` `LOG` `queueMicrotask(()=>{process.exit(3)});42` | report `Error: log`, 9 | report `Error: log`, 1 |
| `process.on("exit",()=>process.exit(5));` `LOG` `queueMicrotask(()=>{process.exit(3)});42` | nothing, 5 | report `Error: log`, 1 |
| `process.on("exit",()=>{throw new Error("le")});` `LOG` `queueMicrotask(()=>{process.exit(3)});42` | report `Error: le`, 3 | report `Error: log`, 3 |
| `LOG` `queueMicrotask(()=>{throw new Error("boom")});42` | report `Error: boom`, 1 | report `Error: log`, 1 |
| `queueMicrotask(()=>{process.reallyExit(3)});42` (an undocumented internal) | nothing, 3 | `42`, 3 |

Node's stacks place the print in a `process` event listener (`printResult` under `process.emit`, from
`process.exit` or a `once` listener), so its throw is any listener's throw. rifty prints in the eval
lifecycle's `beforeExit` (`node-entry.ts` `registerNodeEvalDrainLifecycle`, called by `startNodeEvalFlush`
in `event-loop-keepalive.ts`); a throw there rejects the flush, a `lifecycle-failure`
(`terminateNodeEvalWithoutDrain` → the lifecycle's `terminateUnhandled` → `terminateFatal`; with an
`exit()` queued, `completeFatal` in `process-lifecycle-events.ts`), reported without
`dispatchUncaughtException`, and neither an `'exit'` listener's status nor its error wins (table).
Read from the code, not traced per row. The rifty reports also lack the place header (`isolate-fatal-report-header`) and
show rifty's own frames where the drain ran (`isolate-error-stack-runtime-frames`); a `-p` print that
throws with no listener (`LOG` `42`) is otherwise Node's: report `Error: log`, 1.

A throwing `inspect.custom` as the printed value in place of `LOG` gave the same outcomes in PR #2301's
review (its head, product now on main; not re-run). Other hosts (isolate `runCode` has no `-p`; Workbench terminal, no-COI) not run; the path is the same
`node-entry.ts` code. Trigger: a program whose `-p` print throws beside such a listener, or the next
change to the eval terminal.

Dedup 2027-01-02: `docs/backlog` for `-p`, `print`, `printResult`, `beforeExit`, `reallyExit`;
`docs/process/traps.md`; `docs/adr/README.md` §Declined concepts. Neighbour, not this defect:
`node-eval-exit-before-drain` (an `exit()` before the drain ends 1 when the print throws: parity
`process/eval-exit-print-throws`, declared).

## Challenge

challenge: 2027-01-02 — finding capture; no premise critic (README §Challenge)
