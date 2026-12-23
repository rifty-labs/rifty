# ADR 0628: Owner-published shared-memory metadata mirror answers guest metadata reads

Status: Accepted
Date: 2026-12

> TL;DR: with shared memory the Workbench owner keeps its store's metadata in one in-place shared index (path hash table + per-directory listings, one growable SAB, one writer, one version word); each guest Worker answers `exists`/`stat`/`statOrNull`/`lstat`/`readdir`/`readlink`/`realpath` by looking the path up in place — no per-Worker copy, no replay, no size cliff. Every other call (and every call it cannot answer exactly) stays on sync-RPC.

## Context

npm installs and module resolution are dominated by metadata calls; each is one sync-RPC round trip to the owner (ADR-0011). Contents and all mutations stay on the owner (`mutationGuard`, `EROFS`, install trust).

Measured (Chromium, `npm install express` + a 12k-entry write generator, per-call medians):
- metadata RPC: `statOrNull` 80 µs (n 8813), `lstat` 100, `stat` 120, `realpath` 85, `readdir` 90; 170–445 µs in `npm run` children on a busy owner. Answered from shared memory: 5 µs (`stat` 15).
- first design (append log, each Worker replays it into its own index): owner publish 35–40 µs per mutation (p90 75–95; of it `#created` 11–14, view read-back 9, log append 16–18, bookkeeping ~20); guest-observed write +45…+135 µs. A new process replays the whole log (12.8k entries: +45 ms vs RPC on 300 stats; 40k: +136 ms); log > ½ buffer → off for the session. Write-heavy generator: 5.0 s vs 4.3 s without mirror.

So: per call the mirror must cost O(path), not O(tree), from a process's first call; a write must cost the owner ≲ 15 µs (generator break-even: 0.37 metadata calls per write × ~80 µs saved).

Mechanism sweep (`fault-classes.md` §Class-kill): repo has SAB request/reply rings (ADR-0084), no single-writer/many-reader shared state. New mechanism.

## Decision

1. **Layout.** `packages/vfs/src/mirror`: one growable `SharedArrayBuffer` (initial 1 MiB, `maxByteLength` 1 GiB reserved, pages committed on `grow`), viewed as one length-tracking `Int32Array`. Header: `VER` (even = stable, odd = writer inside a call), `STATE` (1 answer locally, 0 ask the owner), `CAP`, `TABLE`, `ROOT` (entry of the mirrored root). Table: `CAP` (power of 2) slots `[hash, entry]`, linear probing, backward-shift delete, load ≤ ½. Heap (bump-allocated, word-aligned): entry `[kind, pathLen, statLen, statCap, targetLen, listing, indexInParent]` + UTF-8 path + `lstat` JSON (the RPC's own encoding: answers equal by construction; key order differs per store) + link target; listing `[count, cap, child entries…]` (unordered; append, swap-remove).
2. **Every access is an `Atomics` op on that view**, both sides, including bulk copies. Seq-cst everywhere = the version check below is sound on ARM64 too (plain stores after a seq-cst store may become visible before it there). No plain typed-array access to the buffer exists in reader or writer.
3. **Reader** (per call, stateless across calls): load `VER` (odd or `STATE` 0 → RPC); look up: hash full path → probe → compare path words → copy stat/target words out → decode; a miss walks up to the nearest published ancestor (link `ELINK`, file `ENOTDIR`, dir `ENOENT`; following call on a final link `ELINK`; `readlink` of a non-link `EINVAL`); `readdir` sorts names by code unit (every store's order); load `VER` again: equal → return/throw the answer, else retry once, then RPC. No `Atomics.wait`. Answers only normalized, `\0`-free paths inside the root; else RPC, so paths and error codes/messages equal the RPC path. The root's own listing, and a miss with nothing published between it and the root, → RPC (npm overlay: the virtual private root is `lstat`-visible but absent from the container's listing). The reader is total over any bytes: every offset/count read in a section is bounds-checked, loops are bounded by `CAP` and buffer length, a `RangeError` = failed section. First access = any access: O(path length); a miss O(depth) lookups.
4. **Writer** (`ShmMirrorPublisher`, wraps the raw store under `OwnerVfsAuthority`, so every store mutation passes it). Per call: before it, the topmost directory the call may create (missing above its target; `mkdir`: at it) — answered from the index when the parent is a published dir, store `lstat` otherwise; then the call; then read back through the view the owner's `fs.*` handlers answer from (`terminalFs`, npm overlay included): the touched paths, their parents when the call adds or removes a name, subtrees for `rm`/`rename`/`cp` and for the created directory; then one section: `VER` odd → stores → `VER` even, before the call (thrown or not) returns. A mutation of the root or an ancestor republishes all. Steady state allocates only the stat JSON and its bytes.
5. **Consistency invariant.** At every even `VER` the index equals the view under the root as of the end of the last committed call; a reader returns only what it read between two equal even loads of `VER`; a call commits before it returns, so read-after-write holds for the caller and every other realm sees each call whole or not at all. Classes designed out: no reader state survives a call (no log position, generation cache or replayed index: the same-HEAD/stale-generation and two-snapshot bugs have nothing to act on — `statOrNull` is one section); entries are keyed by full path, a listing lives in its directory's entry and changes in the same section, so record order is never a constraint (parent-before-child gone). `VER` (int32, +2 per call) would alias only after 2³¹ calls inside one reader section.
6. **Growth and compaction.** Heap full or table load > ½ → new generation: built from live entries in owner-local memory (`CAP` = 4 × count rounded up to a power of 2, heap = 2 × live bytes), then one section grows the SAB if needed and stores it over the old. A reader holding the old one is inside a section: it sees `VER` change (retry, then RPC); one starting during the copy sees it odd (RPC). Nothing outlives a section, so the old generation's space is reused at once. Cost amortized by the appends that filled the heap.
7. **Off and back.** `STATE` 0 (set inside a section): no project (before `cover`, `uncover` first thing on close and on failed open); the view throws something other than ENOENT/ENOTDIR/ELINK while publishing, or lists a name its `lstat` misses; `grow` refused (past 1 GiB ≈ 3M entries, or out of memory). Back on: the next `cover` (project open) or `resync` (npm image mount: view changed without a mutation), each one compaction from a view walk. Size alone never turns it off below the reservation, so `rm -rf node_modules` + reinstall stays on.
8. **Hosts without shared memory or growable SAB** (no-COI, isolate host, non-isolated page): no mirror → unchanged RPC answers, never a throw.

### Memory

One copy for all Workers (was one index per Worker). ~360 B per entry live (path ~80, stat JSON ~210, entry 28, table 16–32, listing 4–8): 4k ≈ 1.4 MB, 40k ≈ 14 MB, 100k ≈ 36 MB. Committed ≤ 2 × peak live; an SAB never shrinks, so after `rm -rf` the buffer keeps its peak (contents compacted). Re-measured in the PR body.

### Not done

Contents (`readFile*`) and every mutation stay on RPC; no waiting on the writer; no reader-side cache; nothing persisted across reloads; nothing outside the active project's container.

### Trust model

- Owner: publisher held in `OwnerVfsAuthority#fs`; buffer handed to `inheritVfsMirror` (kernel internal entry) at owner start, before any guest code.
- Kernel: `inheritVfsMirror(buffer | null)` — first call per realm wins, no getter; the buffer leaves a realm only inside a spawn spec (`WorkerSpawnSpec.vfsMirror`), like `syncRing`.
- Guest realm: Workbench pre-entry hook (`adoptGuestVfsMirror`) takes it from the spec, locks the kernel setter (also with `null`), keeps it module-local; `node-entry-remote-fs` (and the dev-server child, `worker_threads`) wrap the relay with `guestMirrorReads`; the reader keeps its views in `#private` fields. No global, no property path from `globalThis`/`fs`/`process` (test: `guest-vfs-mirror.test.ts`).
- Guest **can**: read through the mirror what it may read over RPC anyway (metadata of its project container); `import()` a rifty chunk and call exported setters (no-op after lock) or `guestMirrorReads` (read-only answers).
- Guest **cannot**, as an ordinary program: obtain the buffer, write metadata other processes read, mutate anything without the owner.
- Declared (needs guest-replaced intrinsics, same bar as `syncRing`): a guest that replaces `Worker.prototype.postMessage` before spawning sees the spawn spec, buffer included (in-realm: a replaced `Atomics.load` sees the reader's view on its next read), and could then write fake metadata other Workers of this project read. Contents and mutations stay owner-checked.

## Consequences

- Metadata reads inside the project container cost one in-place lookup from a process's first call, at any tree size.
- Owner pays a read-back + a short section per mutation, a compaction per heap fill.
- Owner gone: readers keep the last committed state (the store cannot change without the owner).
- Found, not fixed here (backlog `vfs/opfs-sync-rm-root-leaves-listed-orphans`, `vfs/cp-from-root-into-subtree-copies-before-einval`): `OpfsFsSync` `rm('/', {recursive})` leaves the removed names listed; `cpSync('/', <under />)` copies before its EINVAL. The first turns the mirror off until the next `cover`.
- Follow-ups: content mirror (separate PR).
