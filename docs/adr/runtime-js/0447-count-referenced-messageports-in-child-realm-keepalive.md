# ADR 0447: Count referenced MessagePorts in child-realm keepalive

Status: Accepted
Date: 2026-09

> TL;DR: Node realms give native `MessagePort`s Node's manual reference API (`ref`/`unref`/`hasRef`). A referenced port holds one ADR-0152 keepalive ref until the port is unref'd or closes: its own `close()`, or its `'close'` event after the other end's. Pairs are recorded when the guest calls `MessageChannel`. A pair that `worker_threads` splits between threads keeps two shared words per end, which say that it ended (§6). A release rifty cannot observe is refused by name: any other transfer that would move the other end of a referenced port out of view, or `ref()` on a port whose pair such a one has split. The browser gives no close or detach signal, and the terminal `node` drain has no cap, so an unobserved release would hang forever. Adds a handle class to ADR-0152 §1, as ADR-0158 did.

## Context

`@emnapi/runtime` 1.10.0 (`dist/emnapi.cjs.js:1182-1205`) holds Node open while
napi async work is pending, using `new MessageChannel().port1`. It calls
`ref()` when the count goes 0→1 and `unref()` when it goes 1→0, but only if
those methods exist. Rolldown's wasm32-wasi binding unrefs its own pool Workers
(`rolldown-binding.wasi.cjs:64-90`), so this port is the only holder in Node.
Chromium ports have no `ref`, so the call is skipped and a rifty child drains
while rolldown work is still pending. Real Node shows the same symptom if only
the global ports lose `ref`/`unref`/`hasRef`: `vitest run` exits 0 with empty
output, and a detached rolldown build prints nothing. Evidence:
`docs/backlog/runtime-js/reference/message-port-ref-keepalive-evidence.md`.

What constrains the design (same evidence): Chromium 148 has no MessagePort
`close` event and no way to ask whether a port was detached (a neutered port's
`postMessage`/`close` are silent no-ops). The terminal `node <file>` drain runs
with `capMs: Infinity` (`packages/workbench/src/workers/node-entry-bootstrap.ts`,
the `awaitDrain` in the serve branch). A referenced port whose release cannot
be seen would therefore hang forever, where Node exits. That is not an honest
fault outcome (`docs/process/rules/fault-classes.md`).

Independent DEC-2 decision review, 2026-09-25: justified-with-fixes; the
ADR-0152 §1 extension now carries a dated note in ADR-0152 and a dated README
§Corrections row.

## Decision

1. **Local pairs.** In Node child realms, the global `MessageChannel` becomes a
   `Proxy` of the native constructor, and `node:worker_threads` exports the same
   object. It records each new pair (port → peer) and returns the native channel
   unchanged. Port and channel identity, `instanceof`, `.constructor`, `name`
   and `length` stay native. It is installed with the other realm-compat shims
   (pre-entry, before guest code runs) and skipped when the realm already has
   `MessagePort.prototype.ref` (the Node host). A second bundle reuses the same
   realm-wide state. Rifty's own channels are the native ones, taken when its modules
   load (2026-12-27): their `'message'` listener holds nothing.
2. **Handle class.** `ref`/`unref`/`hasRef` go on `MessagePort.prototype`
   (enumerable methods, as in Node). Each port has one referenced flag. `ref()`
   sets it and adds one keepalive ref; `unref()` clears it and releases that ref.
   Repeated calls change nothing, and a port never releases a ref it does not
   hold. They return `undefined`, and a non-port receiver throws
   `TypeError: Illegal invocation`. A fresh port is unreferenced.
3. **Close releases the pair.** The `close()` wrapper calls the native close,
   marks both ends of the recorded pair closed. Each keeps its ref until its
   `'close'` event (2026-12-27; before: until the call), as Node: one with unread
   messages holds the process. After it `ref()` does nothing. An end whose peer
   moved away lets go at the call. A process that shares its realm (no-COI
   commands) closes at its end the ports that held it (`captureHeldPorts`).
4. **No release after a transfer.** One transfer check covers every entry point
   that can move a port: `MessagePort.prototype.postMessage`, `structuredClone`,
   `Worker.prototype.postMessage` and the realm's global `postMessage`. It reads
   the transfer argument once (the sequence, or the options `transfer` member),
   builds an array from it, and passes that array to the native call (options
   go as an object inheriting the caller's, so Chromium reads any other member,
   such as `includeUserActivation`, from it once). The return value is the
   native one. If the peer of a referenced port is in the list (2026-12-27; before: the port itself too, which Node closes as it moves), the
   call throws `NotImplementedError('MessagePort.transfer.referenced')` before
   anything is detached. After a successful transfer, each recorded port that
   moved is closed here, as Node closes a transferred source; its pair is now
   split. A zero-length probe buffer rides in the list to tell whether anything
   moved, because Chromium silently drops a transfer posted through a closed
   port. `ref()` throws `NotImplementedError('MessagePort.ref.transferred')` on
   the kept end of a split pair, and on a port it did not record (for example,
   one received through a transfer). Every other transfer stays native.
5. Emnapi, rolldown and vitest are not changed.
6. **A pair split by `worker_threads` is linked** (2026-12-27). A port in `workerData` or in a post between
   a creator and its thread travels with its *end*: the pair's id, its side, and four words of shared memory:
   what each end posted, and whether it is over. It is over by its `'close'` event, or by the end of its
   thread. The thread says so itself on the way out (a natural end, `process.exit()`, a throw); of one that
   was terminated or died its creator does, who keeps the ends that went into it. The other end waits on the
   word (`Atomics.waitAsync`, ADR-0469 floor), takes what was posted — the count is written after each post —
   and then has its `'close'`. So `ref()`, a `'message'` listener and `on('close')` work on both ends as in
   Node, and either may go on to another thread. A port that goes another way (through a port,
   `structuredClone`) marks its end lost: the other is again one of §4. A post of an end that is over is
   dropped: Node's thread is gone by then. No COI: `worker_threads.Worker` refuses by name there, so no pair
   is split between threads; the isolate host has no ports.

## Explicit gaps

Each gap is a named throw, or is listed in `docs/public/compat/process.md`:

- **Ports moved past `worker_threads` cannot be referenced.** Node lets you transfer a
  referenced port and ref the other end or the copy. Rifty throws the §4 named
  errors instead; not where the pair is linked (§6).
- **Listener referencing.** In Node, adding the first `'message'` listener
  (including `onmessage`) refs and starts the port, and removing the last one
  unrefs it. Since 2026-12-27 rifty's does too while both ends are here: before, a
  program that only waited for a message ended with code 0 (Vitest 3 with more
  files than forks ran a part of them). So does one of a linked pair (§6). Of another split pair a listener holds
  nothing, as its end is not known; a transfer lets go of a hold only a listener had,
  where `ref()`'s is refused (§4).
- **NodeEventTarget surface.** `on`/`once`/`off` are Node's since ADR-0653; the
  other emitter methods throw by name. `'close'` (2026-12-27): of a pair whose both
  ends are here the realm knows the end, so both are told, the other end after what the
  closed one posted (posts and arrivals are counted, no message is added). The event
  is an immediate of its own, in the async context of the channel. Node has a closing
  phase after the check phase and runs the last closed first; kept as such it could be
  put off for ever by a loop of immediates, and no program seen needs that order. A posted message
  that never reaches the listeners is given up after 1000 turns (one takes two). The object a port moved from is told too. A linked pair (§6) is told the same way; as its
  messages come from another thread, one lost is given up after 1000 timers (4 s or more). Of another split pair the realm does
  not know: `on('close')` there, and a transfer of the other end of a port with such a
  listener, throw `NotImplementedError('MessagePort.close-event')`.
- **Close timing.** After `close()`, Node's `hasRef()` stays `true` until its
  close-callback phase, and `ref()` can still set it in that window. Rifty's too, but
  of a split pair that is not linked (§6): `false` at once. The program ends at the same point in both.
- **Reflection.** `Function.prototype.toString` on `MessageChannel` and on the
  wrapped methods shows the Proxy/wrapper, not native code.

## Rejected

- Patching emnapi, rolldown or vitest: package-shaped, and against the goal's
  generic-handle rule (vitest-run-in-browser goal §Decisions; record
  `docs/backlog/runtime-js/reference/vitest-run-in-browser-evidence.md` §Goal record).
- Prototype methods with no pair record (own `unref`/`close` only). A
  referenced port whose peer closes would hang the terminal drain forever,
  which Node never does.
- Draft PR #351: every guest port untransferable, emulated close events,
  pending-message counting, and a `postMessage` wrapper that lost its return
  value and broke rifty's BroadcastChannel. It is broader than the forcing
  counter needs. Here the refusal covers only referenced pairs, and the return
  value is kept.

## References

- ADR-0152 (drain model, §1 handle set, §4 cap), ADR-0158 (precedent: widened set)
- `packages/runtime-js/src/internal/event-loop-keepalive.ts`
- `docs/backlog/runtime-js/reference/message-port-ref-keepalive-evidence.md`
