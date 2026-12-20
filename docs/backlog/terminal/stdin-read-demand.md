---
area: terminal
status: draft
title: Terminal stdin on read demand — mode ordering, inherited children
created: 2026-12-18
why: A read right after setRawMode can be served cooked, and async-inherit/sh children copy the parent's stdin — Node's tty applies the mode synchronously and shares fd 0
sources: [docs/adr/terminal/0619-owner-line-discipline-makes-terminal-stdin-a-node-tty.md, docs/public/compat/process.md]
code: [packages/kernel/src/worker-stdin.ts, packages/shell/src/terminal-line-discipline.ts, packages/runtime-js/src/builtins/process-stdin-reader.ts, packages/runtime-js/src/builtins/child_process-worker.ts]
---

## Context

Found in the #915 review (R2) and from the shell side in #911. The foreground
child's kernel `WorkerInput` now reads the terminal discipline only on the
child's read demand (`attachStdin`, `unwant`; ADR-0619 2026-12): typeahead,
raw keys while paused, short reads, a spawnSync child that does not read and
a cooked `^D` answering one read match Node (e2e `terminal-stdin-read-demand`; raw keys while paused: unit
`process-stdin-demand.test.ts`). Left (Node 24.16.0 under a PTY,
`rifty-npm-pnpm-research/terminal-tty/stdin-pull/node-readings.txt`):

- `x^D`, then `setRawMode(true)` and `readSync(0)`: Node `7800`; rifty `78` or
  `7800` — `control:tty-mode` (control port) and the read demand (sync RPC) are
  unordered at the owner. Pinned both orders (`run-foreground-child.test.ts`).
  Needs the mode on the ordered channel (#929's tty-mode frames);
- async `stdio: 'inherit'` children and sh's `node` children copy the parent's
  input (`INHERIT_STDIN` push, `spawnUnder` loop): bytes a child leaves are lost
  (`async-child-noread`, `sh-c-children`; parity `child_process/sh-shared-stdin-matrix`
  8 declared cells, `backlog/runtime-js/sh-children-share-stdin`); async pinned
  e2e `terminal-stdin-read-demand` (`async-inherit-kill`). With #929 merged
  (its TTY flags route no bytes), Chromium, both 6f15b4a3f and the merge: a line
  typed while `node → sh -c → node` does not read is lost (Node: the next command
  reads it, `sh-noread`); a reading grandchild reads Node's (`sh-read`). `sh -c`
  typed at the terminal reads Node's on the merge only (6f15b4a3f: lost;
  `sh-c-typed`);
- a flowing stream's demand stands while its JavaScript runs: a line arriving
  then moves into its pipe, and a `pause()` or `process.exit()` before it yields
  keeps or loses it there
  (Node `busy-then-pause`: the tty keeps it, the next command reads it; pinned
  `process-stdin-demand.test.ts`). Needs
  demand tied to the guest's event-loop turn, not its stream state.
- a terminal write held past the discipline's 65 536-slot bound (a paste into a
  program not reading) meets the client's 60 s owner-ack deadline
  (`pty-client.ts` `DEFAULT_ACK_TIMEOUT_MS`): the run's stdin ends for good,
  though the bytes stay readable (Linux: the master write just blocks). Reachable
  on main past ~192 KiB (pump chunk + pipe), now past 64 KiB. Needs a held ack
  that proves the owner alive (no deadline while it holds);
- `TerminalLineDiscipline.#serve` takes before it shifts the reader: an ack that
  writes synchronously re-serves the same reader (one read, two takes). On main
  too; unreachable while acks leave by `postMessage`.

## Next

Children share the parent's input (cut: `rifty-npm-pnpm-research/terminal-tty/stdin-pull/CUT.md`,
PR 3; ~250 lines, net negative expected):

- async `stdio: 'inherit'` children and sh's `node` children read the parent's
  `WorkerInput` (lend widened to concurrent readers, FIFO of reads); the
  `INHERIT_STDIN` push and `spawnUnder`'s forwarding loop go;
- mode before the next read: `setRawMode` on the channel the read takes (the
  `7800` row flips; pinned both orders in `run-foreground-child.test.ts`);
- red → green: async child that never reads → the next command reads the line
  (`async-inherit-kill`, `"yes\n"`; e2e `terminal-stdin-read-demand` declared
  row), `node → sh -c → node` not reading (`sh-noread`), parity
  `child_process/sh-shared-stdin-matrix` 8 declared cells;
- fault rows: parent and child demand at once on one input; child exit with
  demand pending while the parent reads; parent exit with the child reading;
- leaves declared: a `#!/bin/sh` script starting a non-`exec` child stays
  `shell.script.external-command` (lift: `backlog/shell/sh-executor-dash-differences`);
  the no-COI child route (port, no SAB) is declared or refused by name, decided
  there.
