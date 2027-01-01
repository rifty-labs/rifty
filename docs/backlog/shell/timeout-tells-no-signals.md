---
area: shell
status: draft
title: "The process table does not know which signals a `timeout` catches"
created: 2027-01-01
why: "a signal sent to a `timeout` reaches its program, or ends it, otherwise than GNU's; the parent sees another end"
user_story: "As a supervisor that runs `spawn('sh', ['start.sh'])` with `exec timeout 3600 node server.js` in it, I want the server's status after Ctrl-C, but today I see `null SIGINT`."
sources: [https://github.com/rifty-labs/rifty/pull/2247, docs/public/compat/process.md]
code: [packages/shell/src/commands/_timeout.ts, packages/kernel/src/process-signals.ts, tests/integration/exec-group-signal.parity.test.ts, tests/browser-unit/terminal-signals.spec.ts]
---

## Context

GNU coreutils 9.7 and Node 24.16.0, 2027-01-01; `k.cjs` catches the signal and exits 4. `main` at `fa23b9ac65`. Found by the
review of B43 (PR #2247), which leaves these rows as they were unless the table says otherwise.

| `sh -c` line, signal | Node | rifty |
|---|---|---|
| `exec timeout 20 node k.cjs`, `SIGUSR2` by pid | `null SIGUSR2`, k unheard | `4 null`, k hears it |
| `exec timeout -s USR2 3 node k.cjs`, `SIGUSR2` to the group | `4 null` | `null SIGUSR2` |
| a file `start.sh` with `exec timeout --foreground 20 node k.cjs`, COI, Ctrl-C | `4 null` | `null SIGINT` |
| `exec timeout --foreground -k 0.05 3 node x.cjs`, x exits 7 after 300 ms of a `SIGTERM`, `SIGTERM` to the group | `137 null` | `7 null` (`main`: `null SIGTERM`) |
| `exec timeout -s USR2 3 node y.cjs`, y exits 4 on `SIGCONT`, else 7 after 400 ms of a `SIGTERM`, `SIGTERM` to the group | `4 null`: `timeout` sends `SIGCONT` too | `7 null` (`main`: `null SIGTERM`) |
| `bash -c 'timeout 20 node k.cjs'`, `SIGTERM` by pid | `4 null` | `null SIGTERM`: bash does not give a `timeout` its place here (`startsTimeout`), or `SIGUSR2` would reach k |
| `trap '' INT; exec node k.cjs`, `SIGUSR2` to the group | `4 null` | `null SIGUSR2`: the ignored INT looks like a `timeout` |

## What is known

`spawnUnder` and `exec-sync-handler` take a program for a `timeout`'s when its stdio has a `foreground`; the kernel then has
the four signals GNU's always catches (`TIMEOUT_CATCHES`), not the one of `-s`. The shell could say it: one optional field
in `CommandContext` or `ForegroundSignals` (shell) and in `ChildCommandStdio` (runtime-js). These types are exported from the
packages' `index.ts`, so that is a change of public types, not decided. It answers rows 1, 2, 3 and 6; `-k` and `SIGCONT`
need the signal to reach `timeout` itself. Neighbour: [timeout-under-timeout](./timeout-under-timeout.md).
