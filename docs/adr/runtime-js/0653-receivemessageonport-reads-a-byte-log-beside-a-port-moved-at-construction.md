# ADR 0653: receiveMessageOnPort reads a byte log beside a port moved at construction

Status: Accepted
Date: 2026-12-23

> TL;DR: a port moved into a Worker by the constructor's `transferList` posts twice: through the
> port, and as v8-serialized bytes into shared memory, where `receiveMessageOnPort` reads them.

## Context

A browser has no synchronous port read. Sync bridges (synckit: `eslint-plugin-prettier`; esbuild
`*Sync`) all have one shape: `new Worker(…, { workerData: { port }, transferList: [port] })`, a post
to the Worker, `Atomics.wait`, `receiveMessageOnPort` on the kept end. The Worker runs meanwhile
since ADR-0647; the answer sat in a port no one could read.

## Decision

1. Only that shape has a log: a port of a pair made in this realm, listed in the constructor's
   `transferList`, whose kept end stays here. Any other port: `receiveMessageOnPort` throws
   `NotImplementedError('worker_threads.receiveMessageOnPort')`; events work as before.
2. The log is a growable `SharedArrayBuffer`: one writer, one reader, no lock. 20 bytes until the
   first message; read to its end, it is written from its start again.
3. Both ways carry every message in one order, so counts decide: a message read synchronously is
   dropped from the events, one delivered as an event is skipped in the log.
4. Limit 64 MiB of unread messages (a larger reservation is GC pressure, ADR-0628 §Limit). A message
   that does not fit, or bytes cannot carry (a port, shared memory, a platform object), still arrives
   as a `'message'` event; the synchronous read throws by name. Never a wait, never `undefined`.
5. `MessagePort` gets Node's `on`/`once`/`off` (the bridges' thread side uses them); the emitter
   methods that also answer for `addEventListener` listeners throw by name, and so does a
   `'close'` listener: Chromium fires no such event.
6. In the thread, `on('message')` on such a port holds it, as Node's: a thread that only listens
   there would end under a waiting creator. The kept end's `close()` sends one last message, a token
   only the two ends know, after everything it posted; the thread's end drops it and lets go.

## Alternatives

- Bytes only, the port emptied: a kept end that listens for events would need a waker per message.
- A log for every port: each post pays a serialization no one reads.
- Reading in parts through a fixed ring: the writer would block on a reader that may never read.

## Consequences

- A post on such a port costs one more clone and one serialization.
- A message in the log is Node's v8 format, decoded by our deserializer: the same kinds as
  `v8.deserialize`.
- Kill condition: a synchronous `MessagePort` read in the platform.
