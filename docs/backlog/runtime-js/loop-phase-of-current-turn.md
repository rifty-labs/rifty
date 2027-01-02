---
area: runtime-js
status: draft
title: "Event-loop phase order: what rifty knows of the current turn — off the in-process host, and where Node races, fs completions and immediates take orders Node does not give"
created: 2026-11-26
why: "Node orders a loop turn poll (I/O callbacks, messages, sockets) → check (immediates) → timers, and an fs call takes one threadpool round trip to the next poll; rifty knows only its own turns (timer, immediate, I/O completion, main module), so where the turn is foreign or the host has no phases the order differs from Node's"
sources: ["PR #468 external reviews 1–3 (manager-relayed, 2026-11-26)", tools/node-parity-runner/cases/fs/callback-phase-order.case.ts]
code: [packages/runtime-js/src/builtins/timers.ts, packages/runtime-js/src/builtins/fs-io-turn.ts]
---

## Context

Groundwork for a separate "loop-phase model" unit. PR #468 (`ioTurn`): every fs call takes two
turns — an operation turn (an immediate), then its completion (a Node host's `MessagePort`, its
poll; elsewhere the immediate queue). rifty does not know which phase the current turn is. Where
Node races (an immediate pending, poll does not wait for the pool: a call from a timer, an
immediate, the main module), two turns are Node's "pool missed the poll" order; elsewhere they are
Node's only order. Guest-code entries rifty cannot tell apart (turns it does not own): `MessagePort`
messages, `worker.on('message')`, sockets / HTTP, IPC (`process.on('message')`), host-resolved
promises (a host API's `then`, `fetch`).

Tried in PR #468 and dropped (manager decision (b), 2026-11-26), so no next executor repeats it:
a "not poll" flag in `timers.ts` — one I/O turn queued at the call when the call is made in rifty's
own timer turn, immediate turn or the main module's run. It rested on b1 «fs.read callback vs a
timer due now» being a deterministic Node row; Node races it (table below; it
was Acceptance 2 of the unit `fs-callbacks-io-turn`, PR #468). Its costs: the flag leaked into foreign turns that followed a
raise (one-turn completions where Node takes two: tables below); `fs.write(fd, 'data', cb)` +
`Promise.reject` gave `cb` on Workbench/SDK/isolate (two turns: Node's `""`); clearing it by a host
task posted on the immediates' `MessageChannel` broke the pinned no-COI row
`setImmediate(log); Promise.resolve().then(() => process.exit(3))` (run `failed`, 8/8; a
`setTimeout(0)` clear passed it, not investigated). Commits `358cd3612`, `b180494eb`, `e6a69be6a`
(never pushed; the PR body keeps their diffs' summary).

All rows Node v24.16.0. Measured 2026-11-26, Chromium (Playwright) via throwaway carrier specs,
isolate `runCode`, in-process the parity runner.

### Inside an fs callback (`fs/callback-phase-order`)

Each line: in an fs callback `setTimeout(…, 0)`, `setImmediate`, 3 ms busy; and the next `stat`
beside immediates and timers queued before and after it. Node 240/240 under load (8 parallel).

| line | Node | main `c2250727d`, Workbench / SDK | PR #468, Workbench / SDK |
|---|---|---|---|
| `readFile`/`stat`/`read` callback: timer, immediate | `immediate,timeout` | `timeout,immediate` | `timeout,immediate` |
| `promises.readFile` callback: timer, immediate | `immediate,timeout` | `immediate,timeout` | `timeout,immediate` |
| the next `stat` beside them | `immediate<,immediate>,timeout<,timeout>,cb` | `cb,immediate<,timeout<,timeout>,immediate>` | `timeout<,timeout>,immediate<,immediate>,cb` |
| cleared immediate, timer, nested | `first,timer,nested` | = Node | = Node |

rifty's immediates and fs turns are `MessageChannel` tasks on the browser hosts; Chromium ran the
due timer task first: no check phase ahead of timers. In-process (a Node host) = Node.

Isolate, PR #468, 8 runs: each line Node's in 5–7 runs, else a timer first (`timeout,immediate`,
`immediate<,timeout<,immediate>,timeout>,cb`); cleared-immediate line 8/8. The guest runs on the
isolate's thread beside the host loop; the host's 1 ms timers and `setImmediate` deliveries (the
bridge's 0 ms `timerStart`) are queued into the isolate as they come due, so a guest busy wait does
not hold the host's timers back. Same race in `fs/callback-turn-order` on CI (run 45765007596:
`stat`, `read EBADF`, `promises.readFile` `after: timeout<,timeout>`); the isolate test compares that
case without timers. On main the guest's immediates were 1 ms timers.

### Outside an fs callback, and b1 (Node races)

`setTimeout(T, 0)`, `fs.stat(cb)`, `setImmediate(I)`, 3 ms busy, from the context named; main
module: `fs.stat(cb); setImmediate(I)`; b1: its row (`b1-bindings.cjs`). Node v24.16.0, 300 processes
each, macOS: "alone" no own load (other sessions: load 4–25), "load" 16 parallel + 8 CPU burners
(load 25–39); the load column's range adds the round-3 reviewer's ~300 runs. rifty at PR #468 head
(two turns), 30 processes each: in-process through the loader harness and through the parity runner
(the case), isolate through `runCode` / a sandbox `exec`; Workbench / SDK 30 runs (b1 10). Bold: an
order Node never gave (0 of ~900).

| row | Node alone | Node load | in-process | isolate `runCode` / sandbox | Workbench / SDK |
|---|---|---|---|---|---|
| in an fs callback | `I,T,cb` 300 | 300 | `I,T,cb` 30 | `I,T,cb` 29, **`T,I,cb`** 1 / `I,T,cb` 30 | **`T,I,cb`** 30 |
| in an immediate | `T,cb,I` 298, `T,I,cb` 2 | `T,cb,I` 286–300, else `T,I,cb` | `T,I,cb` 30 | **`I,T,cb`** 30 / **`I,T,cb`** 26, `T,I,cb` 4 | `T,I,cb` 30 |
| in a timer | `cb,I,T` 296, `I,T,cb` 4 | `cb,I,T` 293–300, else `I,T,cb` | harness `I,T,cb` 30; parity runner **`I,cb,T`** 8/10 alone, 26/30 under load | `I,T,cb` 25, **`T,I,cb`** 5 / `I,T,cb` 30 | **`T,I,cb`** 30 |
| main module | `cb,I` 289, `I,cb` 11 | `cb,I` 267–284, else `I,cb` | `I,cb` 30 | `I,cb` 30 / 30 | `I,cb` 30 |
| b1 | `timer,read cb,immediate` 284, else `timer,immediate,read cb` | 276 | `timer,immediate,read cb` 30 | — / `timer,immediate,read cb` 30 | `timer,immediate,read cb` 10 |

Linux CI, b1: 35/36 `timer,read cb,immediate` (PR #471 run 45788011611). Pinned: «in an fs callback»
(in-process, `fs/callback-phase-order`); «in an immediate» and «main module» there as «an order
Node gives»; «in a timer» not (parity runner `I,cb,T`); b1 in the streams carrier as a Node race.
Correction (round-3 review): an earlier isolate column (`cb,I,T` from an immediate, `cb,I` main
module, b1 `timer,read cb,immediate`) came from a guest bundle built while the flag was in.

### Foreign turns: messages, workers, HTTP

Program `/tmp/fsturn/entries/entries.cjs` (in the PR #468 body): the entry's handler runs
`setTimeout(T, 0)`, `fs.stat(cb)`, `setImmediate(I)`, 3 ms busy; the message / request was sent
from the context named. 30 runs per row. Node: every row `I,T,cb` 30/30. A `358cd3612` (one turn
outside a completion), B `b180494eb` (flag + clearing task), C `e6a69be6a` (flag alone): all
dropped; D head (two turns). In-process port rows `I,T,cb` 30/30 = Node (A, C, D). Workbench /
SDK the same unless noted.

| entry, sent from | A | B | C | D |
|---|---|---|---|---|
| port message, timer | `T,cb,I` | `T,I,cb` | `T,cb,I` | `T,I,cb` |
| port message, fs callback | `T,I,cb` | `T,I,cb` | `T,I,cb` | `T,I,cb` |
| port message, immediate | `T,cb,I` | `T,cb,I` | `T,cb,I` | `T,I,cb` |
| worker message, timer (Workbench; SDK no Worker) | `T,cb,I` | `T,I,cb` | `T,cb,I` | `T,I,cb` |
| worker message, fs callback | `T,I,cb` | `T,I,cb` | `T,I,cb` 28, `T,cb,I` 2 | `T,I,cb` |
| worker message, immediate | `T,cb,I` | `T,I,cb` | `T,cb,I` | `T,I,cb` |
| HTTP request, timer | `cb,I,T` 28, `T,cb,I` 2 | same | same | `I,cb,T` 28, `T,I,cb` 2 |
| HTTP request, fs callback | `T,I,cb` | `T,I,cb` | `T,I,cb` | `T,I,cb` |
| HTTP request, immediate | `T,cb,I` | `T,cb,I` | `T,cb,I` | `T,I,cb` |

Isolate: no `MessageChannel`, Worker or `http` server in the guest. No browser row equals Node: the
timer runs first (no check phase); `cb` before `I` (A–C) is a one-turn completion in a foreign
turn; D's HTTP-from-timer `I,cb,T` (Node never) not analysed.

### A refused datagram beside an immediate

2026-12-27, Node v24.16.0, Linux: `setImmediate(() => socket.close())`, then `send` on a connected `node:dgram`
socket nobody listens to. Node and Chromium (COI, no-COI): `ECONNREFUSED`, then the immediate. Off Chromium
(isolate, in-process) `pollCallbackQueue` is an immediate: the socket is closed first and the error is never heard
(`dd-trace.test.ts` `order.cjs`). Running it ahead of the next immediate is wrong too when an immediate sent it.

### A due timer beside an immediate, and a delay of 0

2026-12-24, Linux x64, Node v24.16.0 (100 processes per row), main `926a2acf78`, Workbench and SDK
alike (20 runs each, no row varied). Each row: `setTimeout(T, d)`, 20 ms busy, `setImmediate(I)`.
Bold: an order Node never gave.

| context that queued both | Node | main, `d` = 1 | main, `d` = 0 | `d` = 0 with the change below |
|---|---|---|---|---|
| main module, a promise job in it, an immediate | `T,I` | **`I,T`** | `T,I` | **`I,T`** |
| fs callback, timer callback, port message | `I,T` | `I,T` | **`T,I`** | `I,T` |

Without the busy wait, `d` = 0: the lower row is the same; in the upper one Node races, `T,I` 92 to
94 of 100, main always `T,I`, the change always `I,T`. rifty's immediate is a `MessageChannel` task.
Chromium runs it ahead of a due delayed task and behind an undelayed one, so each delay has one
order in every context. After the main module or an immediate Node's next phase is timers.

Node also counts a delay below 1 as 1 ms: `setTimeout(a, 1); setTimeout(b, 0)` runs `a,b`, 100 of
100; main `b,a`, 20 of 20 on both hosts (node-file `timeout-state-clamped-order` allows it). The
change, tried on `926a2acf78` and put off:

```diff
--- packages/runtime-js/src/builtins/timers.ts
-    const requested = delay === undefined ? 0 : delay * 1;
+    const requested = delay === undefined ? 1 : delay * 1;
-    if (owner) this.#arm(trunc(after), undefined, requested < 1);
+    if (owner) this.#arm(trunc(after));
-  #arm(ms: number, start?: number, zero = false) {
+  #arm(ms: number, start?: number) {
-    const delay = zero ? 0 : max(1, ms + stamp - time);
+    const delay = max(1, ms + stamp - time);
```

With it the node-file carrier passed on Workbench and SDK, `timeout-state-clamped-order` pinned
`"node"`. **Condition (manager, 2026-12-24): 0 as 1 ms ships together with due timers ahead of
immediates after the main module.** Alone it turns the upper row's `d` = 0, the best-known example
of this order, against Node.

`rejection-with-queued-work` pins a difference from Node: `Promise.reject(…)` beside
`setTimeout(…, 0)` prints `tick`, `queued`, then the error; Node prints no `queued`. PR #830
(`a592bc388`) kept the host delay of 0 for that row. With the change the browser hosts print Node's
stdout: move the two pins (`no-COI`, `COI`), the isolate's stays.

**Due timers first: prototyped 2026-12-24 on main `f54326db1`, no PR (manager).** The three wrong
cases: a due timer of 1 ms or more behind an immediate queued with it by the main module or an
immediate (Node: timer first); `setTimeout(b, 0)` ahead of an earlier `setTimeout(a, 1)` (Node:
`a,b`); a due `setTimeout(0)` ahead of an immediate queued with it in an fs, HTTP or timer callback
(Node: immediate first). No real program found that sees them: in 721 installed packages no
function queues both so that the order matters (a scan of direct calls in one function's scope).

- Shape: an immediate queued by the main module or an immediate gives its turn to each timer due by
  then; the change above goes in with it. `timers.ts` and the entry, +68/−8 lines, +0.24 KB gzip;
  over #1222 + #1400 five files, +83/−13. Tests and docs not counted.
- **Only over PR #1400.** On main alone nothing marks a port message's turn: its immediate, first in
  Node and on main, came second. Over #1400, which opens every turn, that case is Node's.
- Price of the list: the prototype looks through all armed timers for each due one. 5000 timers of
  1 ms: 38 → 68 ms on the SDK (Node 32). It needs timers kept in due order, not written or measured.
  Loops of 20 000 immediates cost as on main, within noise.
- `beforeExit` stayed finite and as in Node over #1222 + #1400. An unref'd 1 ms interval ran 4 times
  after the last work, main once (`node-eval-unref-timer-fires-during-drain.md`).
- Not checked: Workbench over #1400, timers of same-realm children (the prototype reads the root
  scope's only), the isolate, the node-file carrier on Workbench.

### A due timer among several immediates of one turn

2027-01-01, Linux x64, Node v24.16.0, main `c0e637055e`, 20 runs per row and host, no row varied
(first seen on `665023b699` in review of #2274). A timer's callback queues `setTimeout(timer, 5)`,
`setImmediate(imm1)`, `setImmediate(imm2)`, 20 ms busy: Node and parity runner `imm1,imm2,timer`;
Workbench and SDK **`imm1,timer,imm2`**. Per context, with three immediates (`I1..I3`, timer `T`,
delay `d`), Workbench and SDK alike. Bold: not Node's order for that row.

| queued in | `d` | Node | Workbench / SDK | parity runner |
|---|---|---|---|---|
| a timer callback | 5 | `I1,I2,I3,T` | **`I1,T,I2,I3`** | = Node |
| the main module | 5 | `T,I1,I2,I3` | **`I1,T,I2,I3`** | **`I1,I2,I3,T`** |
| an immediate | 5 | `T,I1,I2,I3` | **`I1,I2,I3,T`** | = Node |
| an fs callback | 5 | `I1,I2,I3,T` | = Node | = Node |
| a timer, an fs callback | 0 | `I1,I2,I3,T` | **`T,I1,I2,I3`** | = Node |
| an immediate | 0 | `T,I1,I2,I3` | = Node | = Node |

New here: the timer splits the immediates of one turn. With one immediate, from a timer callback,
the order is Node's `I,T` (table above, `d` = 1; not run at `d` = 5). Node runs all immediates of the turn in one check
phase; rifty's are one `MessageChannel` message each (ADR-0085), so the host may take a due timer
after the first. Why from a timer and the main module, not from an immediate or an fs callback: not
analysed. The "due timers first" prototype changes immediates queued by the main module or an
immediate: the first row would stay (by its shape; not run). No program that notices is known; none was searched for.
Programs and counts: `reference/loop-phase-immediates-split-by-timer/`.

### No closing phase: `'close'` beside an immediate

2026-12-28 (#1735). libuv closes handles behind every immediate of the turn and ahead of the next
timers. rifty's `'close'` of a client's connection is an immediate of its own, so it is behind
the immediates queued before it only. `socket.destroy()` of an open request, then at once
`setTimeout(…, 10)`, `setImmediate`, 20 ms busy; Node v24.16.0 and the parity runner, 10 runs each, no
row varied:

| `destroy()` called in | Node | rifty |
|---|---|---|
| an immediate | close, timer, immediate | timer, close, immediate |
| a timer, a promise job | immediate, close, timer | close, immediate, timer |

Chromium, both hosts, 12 runs, no row varied: `destroy()`, then the immediate, in a promise job: `close,
timer, immediate`. In an immediate, the other immediate queued ahead of `destroy()`: `immediate, close, timer`
(Node: `close, timer, immediate`).

A client's connection that ends by itself has Node's order, in Chromium too (parity `http/connection-close-order`,
`http/connection-close-beside-timers`): there `immediatesFirst` (`timers-poll.ts`) runs the immediates that
wait at the end of a connection's event ahead of the timers; an event of a timer's callback runs the
timers left of its phase first. Other poll events (fs, messages, `fs.watch`)
do not call it: the tables above stand.

On the server the reply reaches a client of the same program in the turn that ended it, where Node
needs the next poll. `res.end('ok', () => setImmediate(…))`, 10 runs each, no row varied, the same with
`req.socket.destroy()` in that callback:

| | order |
|---|---|
| Node | immediate, server socket close, client response, client end |
| rifty | server socket close, client response, client end, immediate |

Tried and dropped: `'close'` as an immediate of its own. It is behind the program's then, and behind the
client's response too, which Node never gives (parity `http/server-connection-owner` red, 4 rows). The
reply has to wait for the next turn first; its cost for each request is not measured.

Who notices: no ordinary program is known, and none was searched for. It takes a server and its client in
one program (tests of a server in its own process) and an immediate queued where the reply ends, whose
work the client's callback counts on. The server's own `'close'` ahead of its immediates shows with a
client elsewhere too.

### How late a reply's `end()` may be

2026-12-28 (#1735, parity `http/server-whole-reply-unended`). A reply with `Content-Length: 2` whose two bytes
are written, then `end()` in the Nth nested immediate. The client leaves on the answer, by itself or by
`destroy()`: no difference. Node v24.16.0, 18 runs per point, none varied: the last N at which `end()` is ahead
of the response's `'close'`. rifty in Chromium, both hosts, and in the parity runner (the last column there only):

| the bytes written in | Node | rifty | rifty before #1735, client ends / destroys |
|---|---|---|---|
| the request's callback, a promise job of it | 3 | 3 | 3 / 2 |
| an immediate, a timer | 2 | 3 | 3 / 2 |

rifty counts turns from the client's leaving and cannot tell where the write was. It errs to the side that cuts
no `end()` Node lets through.

### A throw in an immediate: ticks and jobs of the callback

2026-12-28, found in the review of #1927, before it too. An immediate queues a tick and a promise job, then
throws; `'uncaughtException'` hears it, a second immediate waits. Node: heard, second immediate, tick, job.
Chromium, both hosts: heard, tick, job, second immediate.

### A throw in an fs callback: the handler's ticks against the next completion

2027-01-01, B05 (`t3/fix-b05-fsync-callback-after-exit`). Two `fs.fsync` on one fd; the first callback throws,
an `'uncaughtException'` listener queues a tick, a promise job, an immediate (left out below: a 0 ms timer, it
races the immediate in both, and the `write` line, a race of its own in Node). Node 24.16.0, 30 runs: `after:tick | after:job | after:imm | cb 2` 20, `cb 2 |
after:tick | after:job | after:imm` 10 — the second callback comes before the handler's ticks (its completion in
the same poll) or after the immediate, never between. rifty, every store (in-process Memory and replica, COI
kernel child): `after:tick | after:job | cb 2 | after:imm`. Changed by B05 for fsync/fdatasync waits one drain
answers, on OPFS `files` (the SDK without `storage`) and on `replica` after a failed save: before (9 of 10 runs each), `cb 2 | after:tick |
after:job | after:imm`, one of Node's two, given by the shared job that also ran `cb 2` after an `exit()`; since,
as every other store and call here. What a program sees: after a throw its listener heard, the listener's ticks
and promise jobs run before the next fsync callback, its immediates after. Accepted as B05's cost (2027-01-02);
pinned in `fs-late-answer-exit.fault.test.ts` with Node's two (118 and 182 of 300). Of 64 programs (throw in the
callback or in a `.then` of `FileHandle.sync` × `uncaughtException`/`unhandledRejection` × what the listener does ×
`exitCode` × 2–3 waits) only this form left Node's set. The program (`log` =
`fs.writeSync(1, s + '\n')`):

```js
const fd = fs.openSync('g', 'w'); let n = 0;
process.on('uncaughtException', (e) => { log('uncaught ' + e.message);
  setImmediate(() => log('after:imm')); process.nextTick(() => log('after:tick'));
  Promise.resolve().then(() => log('after:job')); });
const cb = () => { const i = ++n; log('cb ' + i); if (i === 1) throw new Error('boom'); };
fs.fsync(fd, cb); fs.fsync(fd, cb); fs.write(fd, 'x', () => log('write'));
```

### Stdin and an immediate pause

Work on #814, 2026-12-16. Start a data listener with `abc` ready and
schedule `setImmediate(() => process.stdin.pause())`. Linux Node 24.16.0
delivered data first from the main script and from a timer. In an
`fs.stat` callback it paused first. The Workbench Worker always paused
first. Its I/O completions and immediates share a FIFO. The Duplex starts
reading on the resume tick, after the immediate has entered that queue.
Giving every stdin completion priority would break the fs callback case.

Keep all three origins in the phase model. The [six entry cases](reference/child-stream-stdin/pause/results.tsv)
are open-data and closed × none, read and iterate. Main delivered data
first, with errors on read and iteration. [Follow-up reads on fd 0](reference/child-stream-stdin/pause/origins.tsv)
recovered all three bytes once in all 18 Worker cases. Keep pause from
nested ticks and microtasks ahead of delivery.

## Question

Which turn order can each host give, at what cost? A loop-phase model (poll → check → timers) in
the runtime, telling every entry above apart, is one direction, not designed in PR #468.

## Challenge

challenge: 2026-11-26 — finding capture; no premise critic (README §Challenge)
