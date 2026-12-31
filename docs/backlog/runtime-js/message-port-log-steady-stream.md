---
area: runtime-js
status: draft
title: A split port's log under a steady stream commits its whole 64 MiB direction
created: 2026-12-31
why: a `MessagePort` pair split across `worker_threads` threads that always has one message on its way (a pipeline, window ≥ 2) commits the whole 64 MiB ring a direction once 64 MiB passed, and keeps it until the pair closes, though under 0.4 MiB is unread; Node keeps only what is unread
sources: [docs/adr/runtime-js/0653-receivemessageonport-reads-a-byte-log-beside-a-port-moved-at-construction.md, docs/public/compat/process.md, docs/backlog/runtime-js/reference/message-port-log-steady-stream/evidence.md, docs/backlog/runtime-js/message-port-log-gives-memory-back.md]
code: [packages/runtime-js/src/internal/message-port-log.ts]
---

## Context

Audit I03 (2026-12-29, S4, closed by record 2026-12-31: no fix without a price). The ring places a record at its byte count mod 64 MiB and starts again at its first byte only when every message is consumed (`append`): with one always unread it never does, so it grows to 64 MiB. Messages arrive whole and in order; the memory is the only loss. Bursts heard whole stay small (10 000 × 50 KB, 50 at a time: 2.40 MiB). Numbers: `reference/message-port-log-steady-stream/evidence.md`; `acceptance.ts` there, row 1 red on main.

Not the same as `message-port-log-gives-memory-back` (a log that *was* full of unread bytes cannot shrink); a new log per that item's `## Next` does not help here: this log is never empty.

Tried: a `WRAP` length word, the writer going on at the ring's start over heard bytes once 64 KiB are committed (`reference/…/wrap-fix.patch`). Commits what is unread (0.10 MiB at window 2), postMessage as fast as main. Price: after a wrap the writer has only the committed bytes before the reader until the reader passes the word; a stream and then a stalled listener with 401 × 50 KB unread: main reads 401 synchronously, the patch 2, then `gap` → `receiveMessageOnPort` throws `NotImplementedError('worker_threads.receiveMessageOnPort.unread')` far under the documented 64 MiB (`acceptance.ts` row 2, green on main, red on the patch).

## Next

Owner runtime-js. Trigger: a program short of memory by a pipelined port, or a redesign of the log. A fix without the price needs records that say where the next one is (a jump past the committed end, not only to the start) and a free-space check by place instead of `WRITTEN − READ`: a new protocol of the log, through §Class-kill (`docs/process/rules/fault-classes.md`). Done when both rows of `acceptance.ts` are green beside `message-port-log.fault.test.ts`, with the compat row's steady-stream clause removed.
