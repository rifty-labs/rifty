---
area: vfs
status: draft
title: A save whose HEAD is closing while a read finds a damaged segment is reported clean
created: 2026-12-24
why: the store already knows a listed segment is damaged when the save settles, yet `flush()` reports 0 failures; closing the project then instead of saving once more leaves a tree the next open reports `corrupt`
sources: [ADR-0425]
code: [packages/vfs/src/opfs-replica-store.ts]
---

## Context

Found by the review of PR #1476 (delta 8382655bd..934116287), reproduced there on main 6dbe40f83 and on
934116287. No match in `docs/backlog/vfs`, `docs/process/traps.md`, ADR §Declined concepts
(`grep -rliE "forceBase|reported clean|damaged segment"`).

`OpfsReplicaStore.commit()` publishes HEAD over the segments listed so far. A failed native read sets `#forceBase`,
which the next commit obeys by writing the whole tree; the commit in flight does not look at it after HEAD's write
has begun. Fault class: `provenance-lie` (success claimed without proof).

Order (after a refused tree, as probed):

1. 56 listed segments, segment 1 damaged on the disk; the disk refuses the tree, the small append fits.
2. HEAD's native `close()` is held; `readFile('/tree.bin')` rejects (the damage is found); `close()` succeeds.
3. `flush().total === 0`, 57 segments listed; opening the store again at once: `layoutIssue.kind === 'corrupt'`.

An ordinary append, no tree refused, has the same window (same review). The next save writes the tree and repairs it:
browser-unit row "an unrelated in-flight append cannot clear a detected native corruption repair", which holds this
very window and does not look at the report of the save in flight.

Probe carrier: the real store over a temporary Node adapter of the OPFS file API (Chromium was queued out); the
adapter was not kept. In a browser: `faultNative` of `tests/browser-unit/fixtures/replica-persistence-worker.ts`,
name `HEAD`, phase `before-close`.

Damage found before a HEAD attempt begins, after a refused tree, already fails the save (PR #1476, ADR-0425).
Without a read nothing knows of the damage and the next open reports it (ADR-0425 Decision 4): not this item.
