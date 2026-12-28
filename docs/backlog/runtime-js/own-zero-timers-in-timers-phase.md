---
area: runtime-js
status: draft
title: rifty's own timers of 0 that stand for a poll event count as the program's timers phase
created: 2026-12-28
why: "Node delivers a signal and a worker's message in the poll phase; rifty arms a timer for it, which in Chromium overtakes the immediates that wait and may begin a timers phase"
sources: ["PR #1927", docs/backlog/runtime-js/loop-phase-of-current-turn.md]
code: [packages/runtime-js/src/builtins/process-kill.ts, packages/runtime-js/src/builtins/process.ts, packages/runtime-js/src/builtins/fs-streams.ts]
---

## Context

`net`'s own turns are marked (`loopTurns`, `io/deferral.ts`): the phase `immediatesFirst` ends does not take
them, and they begin none. The timers below are not. The mark alone does not change their place against the
program's immediates: the host still brings a due timer ahead of an immediate's message.

In an fs callback a timer of 0 (`T`), an immediate (`I`), the event (`E`), 5 ms busy; Node v24.16.0 and
Chromium (no COI and COI alike), 20 runs each, none varied:

| where | what the program sees | Node | rifty |
|---|---|---|---|
| `process-kill.ts:204`, a signal to itself | its listener ahead of the immediates | `I T E` | `T E I` |
| `fs-streams.ts:570`, `open` of a write stream | nothing in Chromium: `createWriteStream` is Node's own class there and arms no timer. Which hosts still take this one: not looked at | `I T E` | `T I E` |
| `process.ts:376`, a worker's messages that came before its first listener | not reached: a message posted before the listener, 0 and 60 ms late, came without it | — | — |

`process.ts:376` reads the program's `setTimeout`: a clock that stands still would hold the messages where it is
reached. The signal's is rifty's own, no clock of the program holds it.

Rarer, not measured: `net/src/cross-realm/port-claim.ts:137`, `net/src/ws/bridge.ts` and `in-process.ts`,
`net/src/http/exchange.ts:63`, `net/src/http/socket.ts:563`.
