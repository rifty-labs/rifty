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
| `BroadcastChannel` or `WebSocket`, two listeners, the first throws, an `'uncaughtException'` listener | both, then the error | the error between them: each listener is a turn of its own, where a port's share one (`give`) |
| in a thread, `parentPort.on('message', async () => { throw … })` | `'uncaughtException'` | `'unhandledRejection'`: `parentPort` is an `EventEmitter` (`worker_threads-port.ts`) |

Every browser `EventTarget` walks a copy. Compat ⚠️ `docs/public/compat/process.md` row "`MessagePort#on` / `once` / `off`".

## Next

Owner runtime-js. Trigger: a program that depends on it, or the next change of `give` in
`message-port-sync.ts`. rifty already keeps the listeners (`PortState.added`) but not `onmessage`'s place among them.
Rows against live Node first (`tests/browser-unit/fixtures/receive-message-programs.ts`).
