---
area: terminal
status: draft
title: Terminal stdin on read demand — ^D record, mode ordering, demand per event-loop turn
created: 2026-12-18
why: A cooked ^D ends a terminal program's input for good and a read right after setRawMode can be served cooked — Node's tty gives a zero-length read and applies the mode synchronously
sources: [docs/adr/terminal/0619-owner-line-discipline-makes-terminal-stdin-a-node-tty.md, docs/public/compat/process.md]
code: [packages/kernel/src/worker-stdin.ts, packages/shell/src/terminal-line-discipline.ts, packages/runtime-js/src/builtins/process-stdin-reader.ts, packages/runtime-js/src/builtins/child_process-worker.ts]
---

## Context

Found in the #915 review (R2) and from the shell side in #911. The foreground
child's kernel `WorkerInput` now reads the terminal discipline only on the
child's read demand (`attachStdin`, `unwant`; ADR-0619 2026-12): typeahead,
raw keys while paused, short reads and a spawnSync child that does not read
match Node (e2e `terminal-stdin-read-demand`; raw keys while paused: unit
`process-stdin-demand.test.ts`). Children read the parent's input on their own
demand (PR 3): async `inherit`, sh's `node` children under `npm run`,
grandchildren (browser-unit `terminal-stdin-share`, parity
`child_process/sh-shared-stdin-matrix`). Typeahead left at the end of the run
is dropped, not handed to the next prompt: `raw-stdin-deferred-items` (next PR). Left (Node 24.16.0 under a PTY,
`rifty-npm-pnpm-research/terminal-tty/stdin-pull/node-readings.txt`):

- two `fs.readSync(0)` around a cooked `^D`: Node `0` then `7a0a`; rifty EOF
  forever (the discipline's empty `^D` line reads `null`, which ends the input);
  also `^D` typed ahead for the next command (`ctrlD-typed-ahead`); both pinned
  at rifty's reading (`run-foreground-child.test.ts`);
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
- `TerminalLineDiscipline.#serve` takes before it shifts the reader: an ack that
  writes synchronously re-serves the same reader (one read, two takes). On main
  too; unreachable while acks leave by `postMessage`.

## Next

Cut: `rifty-npm-pnpm-research/terminal-tty/stdin-pull/CUT.md`. PR 2 (#946): a
`^D` record answers one read without ending the input (an inheriting child's
source maps a zero-length answer to `null` today; whoever lands second
reconciles). Mode ordering: open, above.
