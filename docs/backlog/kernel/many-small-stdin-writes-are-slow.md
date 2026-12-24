---
area: kernel
status: draft
title: Thousands of small writes to a child's stdin take seconds
created: 2026-12-24
why: each `child.stdin.write` is a message to the host, one back and a notice to the child, and a read gives one write; Node hands over the whole buffer in a few reads
user_story: As a dev whose script pipes a list line by line into a child, I want it done as fast as in Node, but 12,000 lines take 2–5 s
sources: [docs/adr/kernel/0666-a-spawn-child-s-worker-is-created-served-and-ended-by-the-realm-that-answers-its-parent-s-requests.md]
code: [packages/kernel/src/worker-stdin.ts, packages/kernel/src/hosted-input.ts, packages/runtime-js/src/builtins/process-stdin-reader.ts]
---

## Context

#1441 review, 2026-12-24, COI, Chromium, machine load 32–95. A parent writes 12,000 lines (121 KB), one
`write` each, and ends; time to the child's `'close'`.

| | ms, median (range) | `'data'` events in the child |
|---|---|---|
| Node 24.16.0 | 18–77 | 8–9 |
| before ADR-0666 (`02e06e9ef`) | 2183 (1767–3206), 8 runs | 17,340 |
| with ADR-0666 | 4022 (3138–5416), 8 runs | 17,340 |

More events than writes: the pipe is full, a small read makes room for a part of the next write.

Tried: a read takes all that is in the pipe, up to its length. Two events instead of 17,340; beside the
base in turn, 8 pairs, median 2461 ms against 1930, a pair's ratio 1.3 (0.8–3.6). It took back most of the loss, not
all, so it was left out.

## Direction

Open; nothing profiled. The joined read is right by itself (Node's read(2) does so) and a terminal keeps a
line a read, its source being asked only while the pipe is empty. What is left after it is the messages, three a write: count
them first, then join the creator's writes of one turn, answer `room` once a turn, and send no notice to a
child that has not found the pipe empty.
