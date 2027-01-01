---
area: vfs
status: draft
title: Concurrent replica reads behind thousands of pending ops hold memory quadratic in their count; a Chromium Worker dies near 8 000
created: 2027-01-01
why: an embedder's own Worker on the public `@riftydev/vfs` (`initBackend({ namespace })` + `asyncVfs()`) that writes a few thousand files and reads them back without awaiting each one loses the Worker — in Chromium the whole tab — and with it what was not yet saved; loud, S4 (audit E03); nothing the product ships issues such reads
sources: [docs/adr/vfs/0643-space-opfs-replica-batch-admissions-100-ms-apart.md, docs/backlog/vfs/replica-close-rejects-reads-behind-a-pending-op.md, docs/backlog/vfs/opfs-drain-enqueue-out-of-stack-never-settles.md, docs/backlog/vfs/reference/replica-read-barrier/measured-2027-01-01.txt]
code: [packages/vfs/src/opfs-drain-scheduler.ts, packages/vfs/src/opfs-sync.ts, packages/vfs/src/opfs-replica.ts]
---

## Context

Audit E03. The same barrier as `replica-close-rejects-reads-behind-a-pending-op.md` (what a read behind it
meets at `closeAll()`); this item is its cost. A read of `ReplicaVfs` (`readFile`, `stat`, `readdir`, `exists`, …)
with an op pending at its path, above it or (`readdir`) directly inside awaits `OpfsFsSync.readBarrier` →
`OpfsDrainScheduler.reportingBarrier()`: `allSettled` over the `reporting` of **every** pending op, a fresh one per
read. N reads behind N pending ops: N² promise reactions, held until the ops report.

Commands from the repository root; `$R` = `docs/backlog/vfs/reference/replica-read-barrier`. Full output:
`$R/measured-2027-01-01.txt` (main `93c2a836ff`, Node v24.16.0, Chromium 148.0.7778.96). The OPFS directory is a
stub (`$R/opfs-stub.mts`) in Node, real in Chromium.

**Node**, `node --no-warnings --experimental-transform-types --expose-gc $R/barrier-promises.mts <N> <form>`: heap
still held after the N reads are issued, before the turn ends. `batched` = all N writes, then N `exists()` (the
audit's form); `interleaved` = write `f_i`, `exists(f_i)`, … (each read after an op of its own).

| N | 512 | 1 024 | 2 048 | 4 096 | 6 000 |
|---|---|---|---|---|---|
| batched | 46.6 MB | 179.7 MB | 710.2 MB | 2 828.2 MB | heap out of memory |
| interleaved | 24.2 MB | 91.4 MB | 358.8 MB | 1 422.1 MB | — |

`COUNT=1 … 512 batched`: 270 330 promises while issuing.

**Chromium**, a Worker on the public API (`initBackend({ persistence: 'required', namespace })`, N
`syncMirror().writeFileSync`, N `asyncVfs().exists()`), `$R/browser.probe.ts` (how to run it: its header; Playwright's
300 s a case bounds it): N = 2 048 / 4 096 / 6 000 answer in 1.9 / 9.8 / 19.8 s; N = 8 000 and 12 000: the page
crashes (`crash` event), the Worker fires no `error`, the page's wait for the Worker never ends (the case times out).

## Who issues such reads

| Path | Replica reads behind a barrier | Evidence |
|---|---|---|
| Workbench / Playground owner | none: the realm's async view is `SyncMirrorVfs`; `installation.vfs` is read once, by the storage proof | `workbench-owner-runtime.ts` `setSyncMirror(ownerLinks, { async: new SyncMirrorVfs() })`; `workbench-owner-storage.ts` `proveOpfs` |
| no-COI install (`InstallMirrorVfs` over `asyncVfs()`) | reads only after `isPersistenceClean(path)`: no op at or above a direct path, so no barrier; through a link, one per linked name | `install-mirror-vfs.ts`; the link case: `replica-close-rejects-reads-behind-a-pending-op.md` §In the product |
| guest `fs.createReadStream` in a realm paired with the replica | none: Node's own `internal/fs/streams` over fds (`process-streams.ts`) | `node --import tsx --no-warnings $R/reach-guest-stream.mts 256`: 256 streams, 0 calls of the replica's async surface |
| `git` of a `Shell` without `fileSystem` (`@riftydev/sdk/shell`; ADR-0643 §7 names it) | its repository work goes through the sync mirror (`_sync-vfs.ts` `gitFs`); the async view finds the repository | `node --import tsx --no-warnings $R/reach-git.mts 256`: `git status` of 256 pending files, 1 replica read, 0 behind a barrier |

Left: code that calls the public `initBackend` with storage and then `asyncVfs()` itself, many reads at once
behind many pending writes.

## Promised

ADR-0643 §7: "before its store call a read runs `flush()`'s bounded barrier (`reportingBarrier`: never rejects; a
wedged commit releases it at the report timeout — behind a commit in flight, after that commit too, as `flush()`; a
failed one leaves the read as on main) when an op is pending". Neither ADR-0643 nor the public docs bound what a read
costs while it waits.

## Three attempts, measured (not merged)

Diffs on main `93c2a836ff`: `$R/a-memo-reads.diff`, `$R/b-memo-shared.diff`, `$R/c-chained.diff`
(`git apply`). All three are in `opfs-drain-scheduler.ts`.

- **a** — reads get a barrier of their own (`readBarrier`), reused while no op has been added and no `reporting`
  re-armed since (each op keeps the `reporting` the last barrier covered); `flush()` / `fence()` untouched.
- **b** — the same reuse inside `reportingBarrier`, shared with `flush()`.
- **c** — each read's barrier = the previous read's barrier + the ops it did not cover.

Fuzz: `BASE=<main> TREE=<main + diff> node --no-warnings --experimental-transform-types $R/built-ins-reads.mjs replica 200`
(`../opfs-stack-end/built-ins.mjs` with reads; `READS=1` adds them, `HEALTHY=1` a disk that refuses nothing). A second
checkout: `git worktree add "$TMPDIR/<name>"` (`docs/process/rules/temp-files.md`). main against main: 200 of 200.

| | main | a | b | c |
|---|---|---|---|---|
| batched, held at 512 / 4 096; 6 000 | 46.6 / 2 828.2 MB; out of memory | 2.4 / 8.4; 11.6 MB | 2.4 / 8.4; 11.6 MB | 2.4 / 8.4; 11.6 MB |
| interleaved, held at 512 / 4 096 | 24.2 / 1 422.1 MB | 24.0 / 1 422.1 MB | 23.8 / 1 422.2 MB | 1.8 / 13.9 MB |
| Chromium, N = 8 000 / 12 000 | the page crashes | 2.6 / 4.7 s | not run | not run |
| fuzz logs the same, with reads (both disks) / without | — | 200 / 200 | 196 / 197 | 196 / 200 |
| what differs in the logs | — | — | a `flush()` answers before a `fence()` called before it | reads answer after `flush()` answers they precede on main |
| built-ins a program can replace, with reads | — | fewer only (`allSettled` 1 374 → 1 258, `then` 11 049 → 10 107, `Promise.resolve`, `Array` iterator) | fewer, but `Map.prototype.values` 2 316 → 3 201 | fewer, but `Promise.resolve` outside the calls +1 a store (1 861 → 2 061) |

**a**'s gaps: the interleaved form is not changed (every read follows a new op, so nothing is reused). A reused read
still walks every pending op: memory no longer grows with N², time still does (issuing 6 000 batched: 193 ms, c 96 ms).

Not measured: the §Class-kill sweep (`docs/process/rules/fault-classes.md`) that a reuse of a barrier or a chain
would need; the interleaved form in Chromium; Chromium with b or c.

## Question

Is a replica read's memory behind pending ops to be bounded (and then: a, which leaves the interleaved form
quadratic and adds per-op state on every read's path; c, linear in both forms, where reads answer later than main
against `flush()`; or another carrier), or does the declared limit stand (compat `fs.md`: measured, not promised)?
