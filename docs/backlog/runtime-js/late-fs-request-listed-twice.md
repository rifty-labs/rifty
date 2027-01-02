---
area: runtime-js
status: draft
title: "`process.getActiveResourcesInfo()`: an fs request the store answers with a promise is listed twice until its operation's turn ends"
created: 2027-01-02
why: "A program that counts its pending `FSReqCallback`s (a leak check, a metrics exporter) reads more fs requests than it made: in the callback of a `write` asked before two fsyncs 4, Node 3. Callbacks, their order and the process's end are not affected."
sources: [docs/public/compat/process.md, docs/backlog/runtime-js/node-eval-work-queued-at-exit-runs.md]
code: [packages/runtime-js/src/builtins/fs-io-turn.ts]
---

## Context

Found in the review of B05 (PR #2323), 2027-01-02. An fsync or `statfs` on OPFS holds two entries: the completion
turn of its operation (`ioTurn`) and its wait for the answer (`stillInFlight`), both named `FSReqCallback`; until
that turn ends the request is listed twice. Before B05 too: in the callback of the `write` of `write; fsync; fsync`
(`files`, `replica` after a failed save) and of `write; statfs; statfs` 4, Node 24.16.0 3.

B05 shows it in the callbacks of the fsyncs themselves when the store answers at once (`files`, or `replica` after a
failed save, with nothing left to write): the wait now ends in a turn of its own. Listed in the callbacks of three
equal requests:

| | answered at once | later |
|---|---|---|
| Node 24.16.0 (the running callback's request listed) | 3, 2, 1 | 3, 2, 1 |
| rifty, `fs.write` and `statfs`, before B05 and with it (not listed) | 2, 1, 0 | 2, 1, 0 |
| rifty, fsync, before B05 | 2, 1, 0 | 0, 0, 0 |
| rifty, fsync, B05 | 4, 2, 0 | 2, 1, 0 |

Pinned: `fs-fsync-hold.fault.test.ts`.

- Checked dead end: no name on `ioTurn`'s turn when its operation answered with a promise. The three fsyncs are
  2, 1, 0, but `statfs` takes the same path: two answered at once list 0 in the first callback (before 1, Node 2);
  and `write; fsync` and `fsync; stat; statfs` list one fewer than Node where the double name gave Node's number.
  62 programs, six store set-ups (Memory, `replica`, `replica` after a failed save, `files` at three delays): 46
  points left Node's value, 6 without the edit, 6 between two runs of main. Its test, `instanceof Promise` in
  `ioTurn`, also reads the program's `Promise[Symbol.hasInstance]` on every fs call.

## Question

One entry per request from the call to the end of its callback, as Node's: does it fit every fs call at once (the
running callback's request listed too), `statfs` included? Not tried: the wait holds the loop unnamed and takes the
name when `ioTurn`'s turn ends.

## Challenge

challenge: 2027-01-02 — finding capture; no premise critic (README §Challenge)
