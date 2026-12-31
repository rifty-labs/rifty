# ADR 0653: receiveMessageOnPort reads a byte log beside a port moved at construction

Status: Accepted
Date: 2026-12-23

> TL;DR: a port of a pair that a thread splits posts twice: through the port, and as v8-serialized
> bytes into shared memory, where `receiveMessageOnPort` of the other end reads them.

## Context

A browser has no synchronous port read. Sync bridges (synckit: `eslint-plugin-prettier`; esbuild
`*Sync`) all have one shape: `new Worker(…, { workerData: { port }, transferList: [port] })`, a post
to the Worker, `Atomics.wait`, `receiveMessageOnPort` on the kept end. The Worker runs meanwhile
since ADR-0647; the answer sat in a port no one could read.

## Decision

1. Since 2026-12-27 every pair that `worker_threads` splits has a log each way (before: one, for the constructor's
   `transferList`): `@babel/register` 8 posts a fresh port with each request, piscina's thread reads its own end.
   A side that had posted before the split has none, the counts would not match; nor a pair still here whole:
   `NotImplementedError('worker_threads.receiveMessageOnPort')`; events work as before.
2. The log is a growable `SharedArrayBuffer`: one writer, one reader, no lock. 28 bytes until the
   first message; a ring, so what is read is written over.
3. Both ways carry every message in one order, so counts decide: a message read synchronously is
   dropped from the events, one delivered as an event is skipped in the log. The first synchronous
   read starts the port: its own copies of read messages leave with the next turn.
4. Limit 64 MiB of unread messages (a larger reservation is GC pressure, ADR-0628 §Limit). A message
   that does not fit, or bytes cannot carry (a platform object), still arrives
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
7. All a log knows lies in its shared memory, so an end takes its logs along wherever `worker_threads` moves it: to a
   third thread, back, both ends in one message. One that leaves another way (through a port, `structuredClone`) ends
   them: the other end reads `….unread` by name; events go on.
8. A port may refuse what was just recorded (a value too deep for the browser). The record is taken back and the log ends;
   one the reader took already has no event to drop, so an event is compared with what was posted too.
9. Since 2026-12-29 a message may hold ports and shared memory (piscina's loop hands them to a sleeping thread: Angular's
   compiler). Its bytes have a number in their place; the port carries an envelope `{ value, late, ports }`, told from a program's
   value by a key of rifty's in every thread, for a port may go on with messages on their way. Read synchronously, a port is a stand-in that keeps its calls until the event comes, then passes
   each to the real one; a member with shared memory is an accessor that throws until then. Nothing hands a blocked thread
   either one, so what would wait for them for ever throws: `Atomics.wait` is replaced only while a stand-in has a post to
   send. `close()` of the port they came by waits for the event, or the browser would drop it; until then it does not move on,
   and closed first it gives no such message. `process.exit()` throws while something is unsent.
10. A port posted through a linked port to a thread its poster made keeps its link and its logs (before: lost), so it tells
   its `'close'` and answers `receiveMessageOnPort` there. A word of the pair counts how often a program was
   given it. Once the carrier's other end closed, its sender ends each port it sent and nobody was given since, as Node ends
   the ports of a message nobody takes. A count, for by then the port may have gone on.

## Alternatives

- Bytes only, the port emptied: a kept end that listens for events would need a waker per message.
- A log only where somebody reads: a getter on `receiveMessageOnPort` would tell, but an ES import of the module reads
  every export, and the first read comes after the messages it asks for.
- A log written from its start only when empty: a queue never empty hits the limit on read bytes.
- Reading in parts through a fixed ring: the writer would block on a reader that may never read.

## Consequences

- A post on such a port costs one serialization; and one more clone, so that a getter runs once, unless the value is
  plain data: arrays, object literals and bytes with no getter among them. Chromium, µs without → with: 94 B 2 → 6, 2 KB
  6 → 33, 50 KB 16 → 107, 1 MB of objects 270 → 600; an `ArrayBuffer` 1 MB copied 320 → 710, transferred 70 → 520, 10 MB
  2 600 → 5 800 and 30 → 2 800: its bytes go straight into the log, a transferred one leaves its sender at the call as before. Whole programs, with against without, medians of 5–9 pairs in turns: Vitest 3.2.4
  `--pool=threads` −4 %, piscina `atomics: 'disabled'` +7 % (mean +3 %), comlink 1000 calls +2 %, 10 000 calls without a pause +5 %.
- A creator that never returns to its event loop keeps every message it read, in the port's own queue.
- Shared memory only grows: a log keeps what it once committed (12–30 MB after 10 MB buffers) until both ends drop it.
- A message in the log is Node's v8 format, decoded by our deserializer: the same kinds as
  `v8.deserialize`.
- Kill condition: a synchronous `MessagePort` read in the platform.
