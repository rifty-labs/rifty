---
area: kernel
status: draft
title: Thousands of small writes to a child's stdin take seconds
created: 2026-12-24
why: each `child.stdin.write` is a message to the host, one back and a notice to the child; Node sends what waits for a full pipe in one call (12 `writev` and 174 `write` for 12,000 lines)
user_story: As a dev whose script pipes a list line by line into a child, I want it done as fast as in Node, but 12,000 lines take 1.5–3.3 s
sources: [docs/adr/kernel/0666-a-spawn-child-s-worker-is-created-served-and-ended-by-the-realm-that-answers-its-parent-s-requests.md]
code: [packages/kernel/src/worker-stdin.ts, packages/kernel/src/hosted-input.ts, packages/runtime-js/src/builtins/process-stdin-reader.ts]
---

## Context

A parent writes 12,000 lines (121 KB), one `write` each, and ends; time to the child's `'close'`.
2026-12-24, COI, Chromium.

#1441 review, machine load 32–95:

| | ms, median (range) | `'data'` events in the child |
|---|---|---|
| Node 24.16.0 | 18–77 | 7–9 |
| before ADR-0666 (`02e06e9ef`) | 2183 (1767–3206), 8 runs | 17,340 |
| with ADR-0666 | 4022 (3138–5416), 8 runs | 17,340 |

Since then a read takes all that is in the pipe, up to its length. Three builds in turn, 24 rounds, load 33–67:

| | ms, median (range) | `'data'` events | a round's ratio to main |
|---|---|---|---|
| main (`5d2d736d3`) | 3083 (2068–5347) | 17,338 | |
| the same main again (noise) | 3097 (1839–6524) | 17,338 | 1.01 (0.69–1.35) |
| joined read | 2218 (1516–3299) | 2 | 0.70 (0.54–1.32), below 1 in 23 of 24 |

A run before it, 8 rounds at load 53–141: 0.67 (0.45–1.30), noise 0.78 (0.70–2.12). One 8 MB write:
no difference seen (1.01, noise 1.00, 18 rounds).

Two differences stay:

- through `sh` (`spawn('sh', ['-c', 'node child.cjs'])`) a read still gives one write: `StdinQueue`
  (`child_process-commands.ts`) answers with one chunk. Node there: as for a direct child.
- the pipe is bounded in bytes only, Node's on Linux in the number of writes too: 171 one-byte writes fill
  it, the rest wait in the parent's stream. So `write()` never gives `false` and no `'drain'` comes for
  12,000 lines. And two children that inherit one open stdin and read once each, one after the other,
  over 1,000 one-byte writes: Node gives 171 and then 1 or 829; here the first takes 1,000 and the
  second waits (before the joined read: 1 and 1). With 171 writes or fewer the second waits in Node too.

## Direction

Open; nothing profiled. What is left is the messages, three a write: count them first, then join the
creator's writes of one turn, answer `room` once a turn, and send no notice to a child that has not found
the pipe empty.
