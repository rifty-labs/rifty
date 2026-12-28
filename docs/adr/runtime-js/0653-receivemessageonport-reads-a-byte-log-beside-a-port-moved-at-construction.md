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

1. Only that shape has a log: a port of a pair made in this realm, never posted on here, listed in
   the constructor's `transferList`, whose kept end stays here. Any other port: `receiveMessageOnPort` throws
   `NotImplementedError('worker_threads.receiveMessageOnPort')`; events work as before.
2. The log is a growable `SharedArrayBuffer`: one writer, one reader, no lock. 20 bytes until the
   first message; a ring, so what is read is written over.
3. Both ways carry every message in one order, so counts decide: a message read synchronously is
   dropped from the events, one delivered as an event is skipped in the log. The first synchronous
   read starts the port: its own copies of read messages leave with the next turn.
4. Limit 64 MiB of unread messages (a larger reservation is GC pressure, ADR-0628 §Limit). A message
   that does not fit, or bytes cannot carry (a port, shared memory, a platform object), still arrives
   as a `'message'` event; the synchronous read throws by name. Never a wait, never `undefined`.
5. `MessagePort` gets Node's `on`/`once`/`off` (the bridges' thread side uses them). As in Node
   `'message'` listeners are one account however added (`addEventListener`, `onmessage`): the first
   starts the port, after the last one leaves messages wait for the next. Where two or more
   listen, one rifty listener takes the message and gives it to all of them in one turn (ADR-0664): the
   browser would run ticks and promise jobs between them. One alone, each port of rifty's own among them,
   hears the browser's event. The other emitter methods
   throw by name (`'close'`: ADR-0447).
6. Who hears that an end closed: ADR-0447 §6, since 2026-12-27 for every port `worker_threads` moves (before, a
   last message with a token only the two ends knew, and one end had to stay here). A port that had posted
   here before moves the same way, without a log.
7. The log is of one hop: a thread that passes its end on to a third one closes it, and the kept end reads
   `….unread` by name; events go on.

## Alternatives

- Bytes only, the port emptied: a kept end that listens for events would need a waker per message.
- A log for every port: each post pays a serialization no one reads.
- A log written from its start only when empty: a queue never empty hits the limit on read bytes.
- Reading in parts through a fixed ring: the writer would block on a reader that may never read.

## Consequences

- A post on such a port costs one more clone and one serialization.
- A creator that never returns to its event loop keeps every message it read, in the port's own queue.
- A message in the log is Node's v8 format, decoded by our deserializer: the same kinds as
  `v8.deserialize`.
- Kill condition: a synchronous `MessagePort` read in the platform.
