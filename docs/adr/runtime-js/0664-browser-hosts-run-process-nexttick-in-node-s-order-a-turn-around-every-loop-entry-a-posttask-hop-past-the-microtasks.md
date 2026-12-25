# ADR 0664: Browser hosts run process.nextTick in Node's order: a turn around every loop entry, a postTask hop past the microtasks

Status: Accepted
Date: 2026-12

> TL;DR: on Workbench and SDK a callback the event loop delivers is a turn: its ticks run when it returns, then its promise jobs. A tick queued with no turn open waits for one `scheduler.postTask({ priority: 'user-blocking' })`, which Chromium runs once the microtasks are done. The `Promise.prototype.then` patch is gone there. Isolate and in-process hosts keep a tick as one more microtask.

## Context

Node (`lib/internal/process/task_queues.js`, `src/api/callback.cc`): ticks run when a turn's callback returns, before its microtasks; a tick queued by a microtask runs when no microtask is left. rifty drained ticks in a microtask, ahead of `then` callbacks by a patch: 18 pinned rows were not Node's on both browser hosts, `next dev` printed false «uncached data» lines, a commander test failed under `node --test`. Rules, rows, rejected candidates: `docs/backlog/runtime-js/next-tick-order-as-node.md`. The user chose Node's order on 2026-12-24 with its price in view.

## Decision

1. **State** (`packages/io/src/util/turn.ts`): one per realm under a registry symbol, since a production realm loads several bundles with a copy of the module each.
2. **Browser events**: one way in (`packages/runtime-js/src/internal/turn-events.ts`): the realm's `addEventListener` / `removeEventListener` and the `on*` accessors of `MessagePort`, `BroadcastChannel`, `Worker`, `WebSocket`, `EventSource`, `AbortSignal` run their listener as a turn, whichever file added it. Not turns: an untrusted event (`dispatchEvent`) and an `abort` by `AbortController`, which run inside their caller; an `AbortSignal.timeout()` ends in a task, told by its reason. Not in a page (`document` at load): the one that embeds the SDK runs no guest and keeps its own listeners.
3. **rifty's own steps**: timers, immediates, pool and task completions (`deferPool`, `deferTask`), callbacks (`runNodeCallback`), the start of the process's main (a CommonJS one runs in it, an ES module behind it), `node -e`, `'beforeExit'` listeners and a natural exit's `'exit'` listeners open a turn; `deferTick` queues on the tick queue. Where rifty calls a guest from the continuation of its own `await` (http, net, a child's end) the site opens the turn itself.
4. **Why (3) has no single entry**: a continuation of rifty's `await` and a promise job of the program look the same from outside, and Node treats them differently (`t,p` against `p,t`). Guard: `loop-entries` (node-file rows, both hosts) runs every entry and also goes red when a rifty frame emits to a guest listener with no turn open. It sees only the events it causes. No helper can be made the only way to a guest: a guest listener is reached by the same `emit` on the same emitter that rifty's own listeners, ticks and turns use, and most of those calls already have a turn open. So a new call from an `await` continuation is noticed only by adding its event to `loop-entries.cjs`; a site that needs a turn uses `runTurn`.
5. **A turn that finds ticks waiting** runs behind them, in order, each closed before the next (`next-tick-turn.test.ts`).
6. **Stacks**: `openTurn` … `closeTurn` in the function itself, not a wrapper, where that keeps a frame out of a guest's own error: timers, immediates, `fs` callbacks, the CommonJS main, `node -e`. `setImmediate`'s own port is left out of (2) for that (`opensOwnTurn`). Elsewhere rifty frames are added: one in a browser event's listener, two in an http or net event.
7. **With an async context** (`AsyncLocalStorage`): the turn outside, the context inside; each tick runs in the context it was queued in. Two mechanisms, not one entry: a context is also set inside a running turn.
8. **A waiting hop is no handle**: the process does not end before it (`holdForHop`), but the loop is not alive for it. Counted as a handle, a tick queued in a `'beforeExit'` listener made the event come again without end (rows `next-tick-before-exit-*`).
9. **No `scheduler.postTask`**: the order before this ADR, compat ⚠️; no second mechanism.

## Consequences

- The 18 rows are Node's on Workbench and SDK; `Promise.prototype.then` is the engine's own.
- A tick queued from a promise costs a task: about 2 µs more; 10 000 awaits on ticks 25–38 ms against 5–13.
- Shipped code against main `411d89a65`, Workbench, three alternating rounds, medians: 10 000 awaits on ticks 29–33 ms against 4–6; Express, 200 requests one after another, 33–54 against 70–85; `for await` over 20 000 objects 12–14 against 16–22; a 16 MB file `pipeline` no difference above the noise (97–230 against 102–202, 12 runs each on a loaded machine).
- It rests on Chromium's priority of `user-blocking` tasks over due timers and messages (measured on 108 and 148), not on a specification.
- An error thrown in a tick shows the frames of the turn that ran it, where Node shows `processTicksAndRejections` alone.
- Left: rejections against an immediate queued earlier (`late-unhandled-rejection-drain`), the isolate host (its own item); as before this ADR, a callback of `util.callbackify`, `dns.lookup` or `crypto.randomBytes` can come before a promise job queued after the call, and an error an `fs` callback throws reaches `'uncaughtException'` after that callback's promise jobs.
