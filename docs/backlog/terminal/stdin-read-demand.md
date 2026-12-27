---
area: terminal
status: draft
title: Terminal stdin on read demand — mode ordering, demand per event-loop turn
created: 2026-12-18
why: A read right after setRawMode can be served cooked and a flowing stream's demand outlives its turn — Node's tty applies the mode synchronously and keeps a line nobody read
sources: [docs/adr/terminal/0619-owner-line-discipline-makes-terminal-stdin-a-node-tty.md, docs/public/compat/process.md]
code: [packages/kernel/src/worker-stdin.ts, packages/shell/src/terminal-line-discipline.ts, packages/runtime-js/src/builtins/process-stdin-reader.ts, packages/runtime-js/src/builtins/child_process-worker.ts, packages/runtime-js/src/builtins/child_process-under.ts, packages/runtime-js/src/builtins/process-stdin-inherit.ts]
---

## Context

Found in the #915 review (R2) and from the shell side in #911. The foreground
child's kernel `WorkerInput` now reads the terminal discipline only on the
child's read demand (`attachStdin`, `unwant`; ADR-0619 2026-12): typeahead,
raw keys while paused, short reads, a spawnSync child that does not read and
a cooked `^D` answering one read match Node (e2e `terminal-stdin-read-demand`; raw keys while paused: unit
`process-stdin-demand.test.ts`). Children read the parent's input on their own
demand (PR 3): async `inherit`, sh's `node` children under `npm run`,
grandchildren, a `^D` answering one child read (browser-unit `terminal-stdin-share`, parity
`child_process/sh-shared-stdin-matrix`). Typeahead left at the end of the run
is the next prompt's input (PR #965). Left (Node 24.16.0 under a PTY,
`rifty-npm-pnpm-research/terminal-tty/stdin-pull/node-readings.txt`):

- `x^D`, then `setRawMode(true)` and `readSync(0)`: Node `7800`; rifty `78` or
  `7800` — `control:tty-mode` (control port) and the read demand (sync RPC) are
  unordered at the owner. Pinned both orders (`run-foreground-child.test.ts`).
  Needs the mode on the ordered channel (#929's tty-mode frames, e.g. a sync
  RPC on the process ring); kept out of PR 3 (a second surface: #929's frame
  transport); its own PR or not is open;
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
- inherited children (PR 3, ADR-0619 «Children share the parent's input»): a
  child's read runs on its parent's thread, so a parent in a synchronous loop
  delays it (every child RPC does; Node: independent); the parent closing its
  fd 0 ends an inheriting child's input (Node: the child's fd stays open);
  no-COI children (a port, no demand signal) still copy ahead of their reads;
- an attached source (`WorkerInput.attach`: the foreground child, PR 1; an
  inheriting child, PR 3) is detached at the handle's `'exit'`/`'close'`, not at
  the kernel's fence (`fenceWorker` revokes only a spawnSync loan): a read in
  flight while the accepted end waits for output drain
  (`worker-process.ts` `_scheduleTerminalFinish`) can take a line typed then
  into an input nobody reads. On main too (foreground child); trace only, no
  row (PR #956 review r3). Needs the fence to withdraw attached reads;
- unmeasured: the parent's realm ending while an inheriting child reads (an
  `unref()`'d `stdio: 'inherit'` child, then `process.exit()`): Node's child
  reads on from the tty; rifty's child's source is the parent's reader on the
  parent's thread, and what its read answers then has no row (PR #956 review r2).
  Settles with a browser-unit row against the PTY oracle;
- `TerminalLineDiscipline.#serve` takes before it shifts the reader: an ack that
  writes synchronously re-serves the same reader (one read, two takes). On main
  too; unreachable while acks leave by `postMessage`;
- once `process.stdin` ended at a `^D`, `fs.readSync(0)`/`fs.read(0)` read 0
  for good (the reader's `eofReceived` latch), an inheriting child's read too
  (pinned `process-stdin-demand.test.ts`; Node: the child reads the next line); Node reads a line typed then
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
- `process.stdin` on a `<` file: a `'data'` listener that calls `read(0)` and then throws, the throw
  handled. Node 24.16.0 (`node r.js < big`, 200,000 bytes) reads on: 65536, 131072, 196608, 200000, `end`;
  without the `read(0)`: 65536 alone, as rifty; rifty loses that read and stops (COI and no-COI,
  PR #1788 review r2): `deliver()` stops a file's handle after the throw, whatever the listener asked.
  No row. Trigger: a program that does so;

## Next

Cut: `rifty-npm-pnpm-research/terminal-tty/stdin-pull/CUT.md`. PR 2 (#946) and
PR 3 landed. Mode ordering: open, above.
