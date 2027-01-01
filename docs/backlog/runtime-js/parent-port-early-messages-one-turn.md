---
area: runtime-js
status: draft
title: "Messages a thread got before its program reached parentPort come in one turn"
created: 2027-01-01
why: "a thread whose `--import` preload waits gets the messages that came meanwhile all in one turn: what its handler changes after an `await` comes too late for the next one, and a throw in the first loses the rest and hangs the thread"
sources: [docs/backlog/runtime-js/reference/parent-port-early-messages/repro.case.ts, "PR #2272, 2027-01-01", "audit of 2026-12-29, finding 1 on PR #1590"]
code: [packages/runtime-js/src/builtins/process.ts, packages/runtime-js/src/builtins/worker_threads-kernel.ts, packages/runtime-js/src/builtins/worker_threads.ts]
---

## Context

A thread in a kernel Worker keeps what its parent sends in `#workerIpcBacklog` (`process.ts`) until something
reaches `parentPort`; then one `setTimeout` gives all of it out. Node gives each message a turn. Seen where an
`--import` preload waits (a timer, top-level `await`) or the program first takes `worker_threads` after a wait
of its own. Known cases, not a full list; `a`, `b`, `c` sent right after `new Worker`, Node v24.16.0 against `b80710ec33`,
parity runner, 2027-01-01 (`reference/parent-port-early-messages/repro.case.ts`, its output `repro-main.txt`):

| the thread's handler | Node | rifty |
|---|---|---|
| `log(state, m); await null; state = 'ready'` | `init a, ready b, ready c` | `init a, init b, init c` |
| queues a tick and a promise job | `a, tick a, promise a, b, …` | `a, b, c`, the ticks, the promise jobs |
| throws, an `'uncaughtException'` listener | `a, caught a, b, caught b, c` | `a, caught a`, then the thread hangs |

Another queue, `waiting` in `kernelThreadPort`, has the messages that came after `parentPort` was reached and before it had a
listener. It gives each a turn, of the host's own timer. In Chromium a promise job comes there before a tick of the same
handler (Node: the tick first).

Where:
- COI, a kernel Worker: as above. Parity `worker_threads/parent-port-preload-wait` and node-file
  `worker-early-messages` (rifty's exact output) declare it: red when it is fixed, the first also when one of its
  programs that are as Node's now changes.
- The SDK without a kernel Worker, a thread in its parent's realm (`flushSameRealmMessages`): the same without any
  preload (`same-realm.case.ts`).
- no-COI: `Worker` is refused by name (read, not run).

Beside it, on main whether or not a preload waits (same probe):
- `parentPort.on('message', …); parentPort.unref()`, nothing else holds the thread: Node ends it and gives no
  message, rifty gives all that wait.
- `parentPort.close()` in the handler of the first: Node still gives the two that came, rifty loses them.

## Why it stays

PR #2272 tried to hand the first queue to the second. Three rounds of review, each form broke something that works
on main. Patches to `b80710ec33` beside the probes; `4726018f12` has the last one reviewed, with its tests. One run of
each form, 2027-01-01, a shared machine: `repro-*.txt`, `cost-*.txt` (parity runner), `chromium.txt`.

| form | what it broke |
|---|---|
| `host-timer.patch`: the turns of `waiting` as they are | Chromium: promise jobs before ticks for these messages too, on main the ticks come first; after a throw the next message has the store the thrower entered (parity runner; in Chromium it had not); `shift()` of a long queue: 100,000 messages 1953 ms, main 10, Node 36; each new listener arms a timer for every message that waits: 500 taken by `once()` 37 ms, main 1 |
| `program-timer-unref-shift.patch`: rifty's timer for programs, `unref`ed | a domain the listener was added in takes the handler's errors, also where main is as Node (`domainHeardLate`); `parentPort.on` throws where the program replaced `Timeout.prototype.unref`; 100,000 messages 1970 ms |
| `program-timer-index.patch`: the same timer, unnamed, the queue read by index | the domain as above; the array of a queue that is never empty grows: 3000 messages, 4 at a time, length 3000, on main 4. 100,000 messages 70 ms |

A timer of the program's brings the program's things with it: async context, domain, a hold on the thread, `unref`,
a name in `process.getActiveResourcesInfo()`. Not all were taken off: the domain stayed in both forms, the hold came
back in the second.

A race on main, more often lost with every form, the one below too: `once()` takes the first of 20,000 messages and
sets an `unref`ed timer of 5 ms. The thread has nothing else to do and Node ends it. The timer fired (parity runner, the
last loop of `cost.case.ts` made 12 rounds; not run in Chromium): main 0 of 12, the three forms above 12 of 12,
`host-timer-own-turn.patch` 6 of 12; on a busier machine main too, 12 of 42. With `close()` instead of `once()`:
`program-timer-index.patch` 12 of 12, the others and main 0 of 12, main in other runs up to 2 of 3.

## Next

Try `host-timer-own-turn.patch` first: the host's timer, `enterTurn` + `runInFrame(null)` around the message,
nothing given once the process is ending, the queue read by index and cut when half is read. Run: in `repro.case.ts` only
the two differences "beside it" are left; order in Chromium as Node's; 100,000 messages 48 ms; the array's length 6;
parity `worker_threads/` the same but for the case that declares this. Open: the `once()`
above. Not checked: other cases and unit tests, a throw or a domain in Chromium, a review.

`runtime-js/ipc-backlog-flush-entry-resolution` is about the same timers: a handler set after an `await`.
