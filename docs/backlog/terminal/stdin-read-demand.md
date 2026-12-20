---
area: terminal
status: draft
title: Terminal stdin on read demand — mode ordering, inherited children
created: 2026-12-18
why: A read right after setRawMode can be served cooked, and async-inherit/sh children copy the parent's stdin (a ^D ends theirs for good) — Node's tty applies the mode synchronously and shares fd 0
sources: [docs/adr/terminal/0619-owner-line-discipline-makes-terminal-stdin-a-node-tty.md, docs/public/compat/process.md]
code: [packages/kernel/src/worker-stdin.ts, packages/shell/src/terminal-line-discipline.ts, packages/runtime-js/src/builtins/process-stdin-reader.ts, packages/runtime-js/src/builtins/child_process-worker.ts, packages/runtime-js/src/builtins/child_process-under.ts, packages/runtime-js/src/builtins/process-stdin-inherit.ts]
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
  Needs the mode on the channel the read takes (`control:tty-mode`, #929, is not);
- async `stdio: 'inherit'` children and sh's `node` children copy the parent's
  input (`INHERIT_STDIN` push, `spawnUnder` loop): bytes a child leaves are lost
  (`async-child-noread`, `sh-c-children`; parity `child_process/sh-shared-stdin-matrix`
  8 declared cells, `backlog/runtime-js/sh-children-share-stdin`), and a cooked
  `^D` ends the child's input for good (`spawnUnder` ends its pipe at `null`;
  an async child subscribed with no `fs.read(0)` waiting ends the parent's
  stream and fd 0 too; Node `twice-ctrlD`: `0`, then the next line); async pinned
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
  too; unreachable while acks leave by `postMessage`;
- once `process.stdin` ended at a `^D`, `fs.readSync(0)`/`fs.read(0)` read 0
  for good (the reader's `eofReceived` latch); Node reads a line typed then
  (`endtyped`, `endtyped-later`: `2 7a0a`), `EAGAIN` with none (`streamthenfd`;
  `tty-stdin-fd-nonblocking`). On main too. Needs the stream's end apart from
  fd 0's;
- `WorkerInputSource` answers `null` for EOF and for a withdrawn read: a `^D`
  record the discipline released just before an abort that lands ahead of the
  settle continuation is dropped (`worker-stdin.ts` settle; a unit with a
  synchronous `unwant` after the write shows it). On main too; unreachable while
  the guest's demand changes arrive as tasks;
- the in-process `tty-keys` parity runner (`tools/node-parity-runner/src/tty-keys.ts`)
  posts `stdin:eof` at the discipline's first `null` and stops: a `tty-keys`
  case cannot read past a `^D` (rows after `^D` are unit/e2e only);
- `readSync(0)` while an `fs.read(0)` waits takes what the kernel input already
  pulled for the async read: a line, or now a `^D` record (Node: the async read,
  blocked in the kernel first, gets it: `fdsyncsteal` async `0`, sync `7a0a`;
  rifty sync `0`, async `7a0a`). The line case on main too.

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
  `child_process/sh-shared-stdin-matrix` 8 declared cells; `twice.js` (two
  `readSync(0)` around `^D`, `z⏎`: `0`, `7a0a`) as an async `inherit` child
  and under a Node parent's `spawn('sh', ['-c', 'node twice.js'], {stdio:
  'inherit'})` (typed at the terminal, `sh -c` shares the discipline), and the parent's `readSync(0)` after that
  child exits (next line, not 0);
- closes with it: `backlog/runtime-js/sh-children-share-stdin`,
  `backlog/runtime-js/inherited-stdin-readers-each-get-every-chunk`;
- fault rows: parent and child demand at once on one input; child exit with
  demand pending while the parent reads; parent exit with the child reading;
- leaves declared: a `#!/bin/sh` script starting a non-`exec` child stays
  `shell.script.external-command` (lift: `backlog/shell/sh-executor-dash-differences`);
  the no-COI child route (port, no SAB) is declared or refused by name, decided
  there.
