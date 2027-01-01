---
area: runtime-js
status: draft
title: A split port's log gives back the memory a large message took
created: 2026-12-27
why: the bytes `receiveMessageOnPort` reads lie in a growable `SharedArrayBuffer`, which cannot shrink; after 10 MB buffers a pair keeps 12–30 MB until it closes, so a pool of 8 threads that passes such buffers by its own ports keeps 100–240 MB that Node does not
sources: [docs/adr/runtime-js/0653-receivemessageonport-reads-a-byte-log-beside-a-port-moved-at-construction.md, docs/public/compat/process.md]
code: [packages/runtime-js/src/internal/message-port-log.ts, packages/runtime-js/src/internal/message-port-sync.ts]
---

## Context

Chromium 148, 2026-12-27: `port.postMessage(buffer, [buffer])` of 10 MB, a `'message'` listener at the other end, one to three
on their way at a time: the ring was 12–30 MB. `Worker#postMessage` and `parentPort.postMessage` have no log. A log that grows past what is unread: `message-port-log-steady-stream`.

A new, small buffer in place of the grown one needs both sides to agree when the old one is empty and which of
the two holds the next record: a protocol of its own.

## Next

Owner runtime-js. Trigger: a program short of memory by its ports' logs. Then: the writer, seeing the log empty and large,
starts a new one and sends it ahead of the next message; the reader changes over at that message's number.
