---
area: terminal
status: draft
title: Ctrl+C in the Workbench terminal runs a program's SIGINT handler, as on a Linux PTY
created: 2026-12-18
why: Node calls a `process.on('SIGINT')` handler and the program picks its own status; rifty ends the program (130) without calling it, so Vite, servers and CLIs that clean up on SIGINT skip their cleanup
sources: [docs/adr/terminal/0619-owner-line-discipline-makes-terminal-stdin-a-node-tty.md, docs/backlog/distribution/no-coi-stop-sigint-listener-status.md]
code: [packages/shell/src/terminal-line-discipline.ts, packages/workbench/src/workers/pty-server.ts, packages/workbench/src/glue/run-foreground-child.ts, packages/runtime-js/src/builtins/process.ts]
---

## Context

Finding. Live Node 24.16.0 under a Linux PTY (bash), cooked mode, `ab` typed
then `^C` (evidence `rifty-npm-pnpm-research/terminal-tty/sigint-restore.txt`):

| program | Node | rifty (ADR-0619) |
|---|---|---|
| no handler | echo `ab^C`, status 130 | same |
| `process.on('SIGINT', () => { …; process.exit(7) })` | handler runs, prints, status 7 | echo `ab^C`, program killed (SIGTERM path), status 130, handler not called |

Same path, #915 R3 (`rifty-npm-pnpm-research/terminal-tty/review/codex-r3/`):
`run.exited` reports `signal: 'SIGTERM'` for a cooked `^C` (Node: SIGINT);
a shell builtin reading the terminal (`cat | show`) stays blocked after `^C`
until its next read returns (`owner.txt`; bash ends the whole pipeline).
Main's page Ctrl+C (`pty:signal` → abort) behaves the same.

The discipline's ISIG calls the run's abort; `runForegroundChild` kills the
child: `handle.kill`, a hard end. `handle.signal` delivers a catchable signal
since 2026-12-23 (ADR-0634); the stop does not use it. Same family:
`distribution/no-coi-stop-sigint-listener-status` (no-COI stop status).

Seen with Vite 8.4.1: its SIGINT listener removes `node_modules/.vite/lock/*`;
after a rifty stop the file stays. The next start clears it, its pid being gone
(`tests/browser-unit/vite-restart-lock.spec.ts`).

### Process tree (#929, decision 176, 2026-12-19)

Cooked `^C` with a parent waiting on an inherited-stdio child
(`tests/browser-unit/fixtures/tty-inherit-programs.ts`, rows `* sigint`,
pinned as declared):

| | output after the child's shape line | status |
|---|---|---|
| Node 24.16.0 under a PTY, 25 of 25, direct and through sh | `^C` | SIGINT (bash: 130) |
| the same, the parent listening for SIGINT, 25 of 25 | `^CP exit null SIGINT isRaw=false` | 0 |
| rifty | `^CP exit null SIGTERM isRaw=false` | run.exited `signal: 'SIGTERM'` |
| rifty main a2b967d39 (child not a TTY there) | `^CP exit null SIGTERM isRaw=false` | run.exited `signal: 'SIGTERM'` |

rifty ends the child first; the parent's `'exit'` listener runs and prints.
Evidence: `rifty-npm-pnpm-research/terminal-tty/inherit/seams/`
(`green-routes-fix.log`, `main-a2b967d39-sigint-tree.log`). Delivering SIGINT
to the foreground group as a signal (Next) closes it: flip the rows to Node's
reading.

## Next

Deliver SIGINT to the foreground process group as a signal: a listener runs
and the process lives on; no listener → Node's default (130). A program that
ignores SIGINT must stay stoppable by the tab's stop (SIGTERM/kill). Parity:
`tty-keys` case with a handler under the PTY oracle.
