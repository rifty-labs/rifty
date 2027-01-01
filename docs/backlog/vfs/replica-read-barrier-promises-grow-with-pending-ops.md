---
area: vfs
status: draft
title: Concurrent replica reads behind thousands of pending ops hold memory quadratic in their count; at 8 000 a Chromium tab crashed
created: 2027-01-01
why: an embedder's own Worker on the public `@riftydev/vfs` (`initBackend({ namespace })` + `asyncVfs()`) that writes thousands of files (6 000 answered, 8 000 did not) and reads them back without awaiting each one loses the Worker — in Chromium the whole tab — and with it what was not yet saved; loud, S4 (audit E03); nothing the product ships issues such reads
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
`$R/measured-2027-01-01.txt` (main `93c2a836ff`; `packages/vfs` the same at `cc1d7341bc`; Node v24.16.0, Chromium 148.0.7778.96). The OPFS directory is a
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
300 s a case bounds it): N = 2 048 / 4 096 / 6 000 answer in 2.2 / 7.6 / 13.7 s (`totalMs`); N = 8 000 and 12 000:
the page crashes (`crash` event), no `error` of the Worker reached the page before that, the page's wait for the
Worker never ends (the case times out). Between 6 000 and 8 000 nothing was run.

## Who issues such reads

| Path | Replica reads behind a barrier | Evidence |
|---|---|---|
| Workbench / Playground owner | none: the realm's async view is `SyncMirrorVfs`; `installation.vfs` is read once, by the storage proof | `workbench-owner-runtime.ts` `setSyncMirror(ownerLinks, { async: new SyncMirrorVfs() })`; `workbench-owner-storage.ts` `proveOpfs` |
| no-COI install (`InstallMirrorVfs` over `asyncVfs()`) | reads only after `isPersistenceClean(path)`: no op at or above a direct path, so no barrier; through a link, one per linked name | `install-mirror-vfs.ts`; the link case: `replica-close-rejects-reads-behind-a-pending-op.md` §In the product |
| guest `fs.createReadStream` in a realm paired with the replica | none: Node's own `internal/fs/streams` over fds (`process-streams.ts`) | `node --import tsx --no-warnings $R/reach-guest-stream.mts 256`: `require` and ESM import, 256 streams each, 0 calls of the replica's async surface |
| `git` of a `Shell` without `fileSystem` (`@riftydev/sdk/shell`; ADR-0643 §7 names it) | one at a time: objects, index and status go through the sync mirror (`_sync-vfs.ts` `gitFs`); the async view finds the repository and serves `apply`, `rm`, `rev-parse`, `clone`, each read awaited before the next | `node --import tsx --no-warnings $R/reach-git.mts 256`: `git status` of 256 pending files, 1 replica read, 0 behind a barrier; `git apply` to 256 pending files, 514 reads, 1 behind a barrier |

Left, both an embedder's own code in a Worker after the public `initBackend` with storage, many reads at once behind
many pending writes: calls of `asyncVfs()`, and `createReadStream` imported from `@riftydev/runtime-js/builtins/fs`
(not the guest's: `fs-streams.ts` asks `asyncVfs()`; `reach-guest-stream.mts 256`: 256 streams, 256 barriers; the
product's own realms pair `SyncMirrorVfs`).

## Promised

ADR-0643 §7: "before its store call a read runs `flush()`'s bounded barrier (`reportingBarrier`: never rejects; a
wedged commit releases it at the report timeout — behind a commit in flight, after that commit too, as `flush()`; a
failed one leaves the read as on main) when an op is pending". Its cost there: "a barrier costs one commit of what
gathered"; the memory of the waiting reads is not in it. Neither ADR-0643 nor the public docs bound that memory.

## Three attempts, measured (not merged)

Diffs on main `93c2a836ff`: `$R/a-memo-reads.diff`, `$R/b-memo-shared.diff`, `$R/c-chained.diff`
(`git apply`): `opfs-drain-scheduler.ts`; a and c also `OpfsFsSync.readBarrier` (`opfs-sync.ts`), which calls it.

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
| Chromium, N = 8 000 / 12 000 | the page crashes | 2.6 / 4.6 s | not run | not run |
| fuzz logs the same, with reads (both disks) / without | — | 200 / 200 | 196 / 197 | 196 / 200 |
| what differs in the logs | — | — | a `flush()` answers before a `fence()` called after it; on main after it | reads answer after `flush()` answers they precede on main |
| built-ins a program can replace, with reads | — | fewer only (`allSettled` 1 374 → 1 258, `then` 11 049 → 10 107, `Promise.resolve`, `Array` iterator) | fewer, but `Map.prototype.values` 2 316 → 3 201 | fewer, but `Promise.resolve` outside the calls +1 a store (1 861 → 2 061) |

a and b leave the interleaved form as it is (every read follows a new op, so nothing is reused). All three add a field
to every op, and each read still walks every pending op: memory no longer grows with N² where the table says so, the
walk still does (issuing 6 000 batched: a 193, b 93, c 96 ms).

Not measured: the §Class-kill sweep (`docs/process/rules/fault-classes.md`) that a reuse of a barrier or a chain
would need; the interleaved form in Chromium; Chromium with b or c.

## Question

Is a replica read's memory behind pending ops to be bounded (and then at which price: the interleaved form left
quadratic, a and b; an order of answers other than main's, b and c; or another carrier), or does the declared limit
stand (compat `fs.md`: measured, not promised)?
