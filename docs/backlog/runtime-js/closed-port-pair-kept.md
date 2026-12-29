---
area: runtime-js
status: draft
title: A closed MessagePort pair is still kept in three rarer orders
created: 2026-12-29
why: a program that closes its end of a pair and only then sends the other end to a `Worker` keeps every such pair until it exits; no real program known to do it
sources: [docs/adr/runtime-js/0447-count-referenced-messageports-in-child-realm-keepalive.md, "Opus review of PR #1978 at ee45382c42, 2026-12-29, Chromium"]
code: [packages/runtime-js/src/internal/message-port-ref.ts, packages/runtime-js/src/internal/message-port-link.ts]
---

## Context

#1978 lets a closed pair go while the thread of its other end is busy. Left, with the pairs still held (16 bytes of
shared memory each and their records):

| Order | Held | Until |
|---|---|---|
| `port1` posts and closes, then `port2` goes to a thread (before #1978 too) | 641 of 641 | the program's end, even with the thread over |
| both ends sent, one thread is `terminate()`d, the other is busy | 400 of 400 | the busy thread closes its end |
| both ends sent, one thread closes its end, the other is busy | none: right, but no row holds it (the condition in `known`) | |

The first, over the counting `SharedArrayBuffer` proxy of `tests/browser-unit/port-ends-memory.spec.ts` (`BUSY`):

```js
for (let i = 0; i < 641; i++) {
  const { port1, port2 } = new MessageChannel();
  port1.postMessage(1);
  port1.close();
  await once(port1, 'close');
  thread.postMessage(port2, [port2]);
}
// three times: await gc({ type: 'major', execution: 'async' })
```

Fixes the review tried, its programs green with them; no row of the repo has run on them:
- `moveAway`: `if (stays && !peer.over) follow(peer)`: an end that is over waits for nothing. 1 of 641.
- `endOver` itself wakes the waits on the other side's word, in place of `stopWaiting` in `release`: `over()` of an
  ended thread goes through it too. 100 of 400, the last ones before the next sweep.

Beside it: `tests/browser-unit/port-log-memory.spec.ts` was red once with `left while 100 closed ports are kept 2`
(expected 0; job 162113609633, 2026-12-29), on its old `gc()`. Not reproduced: 30 of 30 green on two cores with that
same `gc()`. Since #1978 the row collects with no stack to scan (traps `sync-gc-keeps-by-stack`); red again there means
the product keeps a log.

Dedup: `worker-threads-port-pair-between-two-threads` is about what such a pair delivers, not what it keeps.
