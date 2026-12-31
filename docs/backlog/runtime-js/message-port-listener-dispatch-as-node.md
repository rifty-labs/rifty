---
area: runtime-js
status: draft
title: "A `MessagePort` gives a message to its listeners as Node's `EventTarget`: a live list"
created: 2026-12-25
why: rifty gives a port's message out through the browser's `dispatchEvent`, which walks a copy of the listeners; Node's walks the live list
sources: [docs/public/compat/process.md, docs/adr/runtime-js/0653-receivemessageonport-reads-a-byte-log-beside-a-port-moved-at-construction.md]
code: [packages/runtime-js/src/internal/message-port-sync.ts]
---

## Context

Found by the review of #1485's merge with #1400 (ADR-0664); Node v24.16.0 against COI Workbench, Chromium 148.
No message is lost or given twice to a listener that was there when it came. Port `a`, its pair sends 1, 2, …:

| Program | Node | rifty |
|---|---|---|
| `a.once('message', A)`, `A` adds `on('message', C)`; then `a.once('message', B)` | `A1 B1 C1`, `C2` … | `A1 B1`, `C2` … |
| `BroadcastChannel`, or `WebSocket` to an outside server, two listeners, the first throws, an `'uncaughtException'` listener | both, then the error | the error between them: each listener is a turn of its own, where a port's share one (`give`) |
| in a thread, two `parentPort.on('message')` listeners, the first throws, nobody takes the error | both, the ticks, then the end | the end at once: `parentPort` is an `EventEmitter` (`worker_threads-port.ts`) |
| in a thread, `parentPort.on('message', async () => { throw … })` | `'uncaughtException'` | `'unhandledRejection'`, for the same reason |
| `BroadcastChannel`, or `WebSocket` to an outside server (read, not run), a tick waits as the message comes (`turnMustWait`), two listeners, the first calls `stopImmediatePropagation()` or removes the second (run 2026-12-31, COI and no-COI) | the second is not called | it is, for that message: each listener was put off on its own |
| the same wait, the first listener gives its event to another target: `other.dispatchEvent(event)` | throws `ERR_EVENT_RECURSION` | `other`'s listener runs and reads the first target as `currentTarget`; with no tick waiting the browser throws `InvalidStateError` |
| the same wait, a listener looks at the event itself or puts a `currentTarget`, `eventPhase` or `composedPath` of its own on it | the three are `Event.prototype`'s; its own stays | they are the event's own while the listener runs (`atTarget`; for good if it seals the event, then read as after the dispatch), and the program's own is gone when the listener returns |
| the same wait, the tick itself takes the listener off, sets `onmessage = null`, closes the channel, or adds a listener (run 2026-12-31, COI and no-COI) | the tick runs before the message is given: nobody hears it; the added one hears it | the browser walked the listeners before the tick: the old one hears it, the added one does not |
| an `'exit'` listener of a `Worker` or a child queues a tick and a job, then throws | the error, the tick, the job | the tick, the job, the error |

Every browser `EventTarget` walks a copy. Compat ⚠️ `docs/public/compat/process.md` row "`MessagePort#on` / `once` / `off`".

## Next

Owner runtime-js. Trigger: a program that depends on it, or the next change of `give` in
`message-port-sync.ts`. rifty already keeps the listeners (`PortState.added`) but not `onmessage`'s place among them.
Rows against live Node first (`tests/browser-unit/fixtures/receive-message-programs.ts`).
