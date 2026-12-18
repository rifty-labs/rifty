---
area: terminal
status: draft
title: Ctrl+C ends a shell builtin blocked reading the terminal
created: 2026-12-18
why: In a Workbench terminal, `cat` with no file waits on terminal input; Ctrl+C aborts the run's signal but not its stdin, so the read never ends, no exit comes and the terminal stays busy
code: [packages/workbench/src/workers/pty-server.ts, packages/shell/src/commands/cat.ts, packages/shell/src/commands/wc.ts]
---

## Context

Observed 2026-12-18 on branch `t3/terminal-close-hangup` (base main `0f1419411`), probe:
a real `createPtyServer` + `Shell`, `pty:exec` `cat`, then `pty:signal` SIGINT
20 ms later. Output: `SIGINT on cat: HUNG after 2s [ 'pty:ready', 'pty:run-ready' ]`,
so there was no `pty:exit`. `PtySessionActor.signal()` only calls
`run.controller.abort()`. `cat`/`wc` read `ctx.stdin` through `readAllStdin` until it returns `null`,
and nothing ends that queue on a signal. The run is started with
`awaitAbortSettlement: true`, so the shell waits for the builtin.

Closing the tab is the way out: the terminal-close-hangup PR ends the run's stdin
on a hang-up, and a `pty-server.test.ts` row covers it. Ctrl+C was kept out of
that PR.

A user action reaches it: run `cat` in a Workbench terminal and press Ctrl+C.
Not yet observed in a browser.

## Question

- Expected but not verified: the builtin ends and the run reports 130, as with bash under
  a PTY. That needs a pinned oracle: command, output and version.
- Which builtins are affected? `head`, `tail` and `grep` also read stdin
  (`readAllStdin` / `stdin.read()`), but only `cat` was probed.
- What does Ctrl+C do to input that is queued but not yet read? Linux flushes
  the queue on INTR unless NOFLSH is set. This needs the same oracle.
- Does the line discipline of #915 (not on main yet) own this path once it lands?
