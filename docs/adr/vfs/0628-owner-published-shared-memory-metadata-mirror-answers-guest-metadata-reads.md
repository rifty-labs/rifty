# ADR 0628: Owner-published shared-memory metadata mirror answers guest metadata reads

Status: Accepted
Date: 2026-12

> TL;DR: with shared memory the Workbench owner keeps its store's metadata in one in-place shared index (entries keyed by parent + name, one growable SAB ≤ 64 MiB, one writer, one version word); each guest Worker answers `exists`/`stat`/`statOrNull`/`lstat`/`readdir`/`readlink`/`realpath` by walking it in place. No per-Worker copy, no replay, no size cliff below the limit. Every other call, and every call it cannot answer exactly, stays on sync-RPC. Layer 1 (`packages/vfs/src/mirror`) = structure, publisher, reader; wiring into Workers = #1004.

## Context

npm installs and module resolution are dominated by metadata calls; each is one sync-RPC round trip to the owner (ADR-0011). Contents and all mutations stay on the owner (`mutationGuard`, `EROFS`, install trust).

Measured (Chromium 148, `npm install express` + a 12k-entry write generator, per-call medians):
- metadata RPC: `statOrNull` 80 µs, `lstat` 100, `stat` 120, `realpath` 85, `readdir` 90; 170–445 µs in `npm run` children on a busy owner. From shared memory: 5 µs.
- first design (append log replayed per Worker): owner 35–40 µs per mutation; a new process replays the whole log (40k entries: +136 ms on 300 stats); log > ½ buffer → off for the session. Rejected.

Mechanism sweep (`fault-classes.md` §Class-kill): repo has SAB request/reply rings (ADR-0084), no single-writer/many-reader shared state. New mechanism.

## Decision

1. **Layout** (`layout.ts`). One growable `SharedArrayBuffer` (1 MiB initial, `maxByteLength` 64 MiB), fixed-length `Int32Array` views recreated after `grow` (length-tracking views: 4–5× slower reads). Header `VER` (even stable, odd = writer inside a call), `STATE` (1 = answer locally), `ROOT`, root path text, `TABLE`, `CAP`, `GEN`. Table: `CAP` (power of 2) slots `[hash, entry]`, key = (parent entry, name), FNV-1a over parent + UTF-16 units, linear probing, tombstones, load incl. tombstones ≤ ½. Entry (32 words): kind, parent, first child, next/prev sibling, name, link target, stat template + ≤ 10 float64 numbers. Texts are UTF-16 code units (lone surrogates kept; no encoder). Children = unordered intrusive list: add/remove O(1).
2. **Stat encoding.** The `lstat` as the RPC encodes it: per-shape JSON template (`template.ts`, `JSON.stringify` order, numbers cut out; ≤ 64 shapes per generation, interned once) + the numbers in binary. The reader rebuilds the text and `JSON.parse`s it inside its section: answers equal the RPC's by construction. No shape / > 10 numbers / > 64 shapes → entry opaque, its stat asked of the owner.
3. **Every buffer access is an `Atomics` op**, both sides. Seq-cst = the version check is sound on ARM64 too.
4. **Reader** (`client.ts`, stateless across calls; template pieces cached per `GEN`, kept only from a validated section). Section: `VER` odd or `STATE` ≠ 1 → owner; walk; `VER` again: equal → answer, changed → retry once, then owner. Any throw inside (a `RangeError`, a `JSON.parse` of torn text) = torn section, never surfaced; every offset/length is bounds-checked, every loop bounded by `CAP`/buffer length; no `Atomics.wait`, no spin. Errors are built after validation.
5. **Absent ≠ ENOENT unless authoritative.** Owner when: path outside the root, not normalized (empty, `.`, `..` names), containing NUL, or not well-formed UTF-16 (a lone surrogate: a binary request carries the path as UTF-8, U+FFFD); an opaque stat. Authoritative: a miss under a published directory, the root's included (`ENOENT`); a file on the way (`ENOTDIR`); a link on the way (`ELINK` at its prefix, as the raw store: links are resolved above it); `readlink` of a non-link `EINVAL`. `readdir` sorts by UTF-16 code unit (every store's order).
6. **Writer** (`ShmMirrorPublisher`, wraps the raw store under `OwnerVfsAuthority`, so every `FsSync` mutation passes it; a store method outside `FsSync` (`restoreStatSync`, OPFS `refreshIndex`) or a second writer on the same backend (an async `MemoryVfs`) bypasses it: the caller does not use one under a covered root). Claim: answers under `root` equal **the store's**. After each call (thrown or not) that named a path under `root`, before it returns: one section, inside it read back from that store what the call named (a call naming only paths outside opens none: readers stay local). No view: where the owner answers through an overlay that differs from the store, the caller covers only a root under which it answers as the store (readers ask the owner outside it; the npm image sits under `guestPrivateRoot`, not under the project root). Rule: the named path and its parent (stores restamp it: Node on create, `MemoryFsSync` also on overwrite); a path gone → removed; an unpublished target → its top, if the store now holds it, inserted under the nearest published ancestor (`mkdir -p`, cp create the rest as one subtree; a call that threw midway left that much). Shortcuts, each exact by the store's semantics alone: (a) a held entry keeps its children and kind (no call but cp and rename onto it changes them; a kind change reads as unfollowable → off); (b) `rename` where the store holds the node `src` held (`ino`, kind) at `dst`: O(1) relink, subtree kept, what it replaced removed; (c) cp and the `dst` of any other rename → the subtree read again (`fresh`). Guard: a whole-tree differential fuzz against the store, operands drawn over every path it holds, Memory and OPFS; each shortcut has a mutant that reds a row. A call touching the root or above → full rebuild (`#reset`), whether it changed anything or not (declared cost, below).
7. **Consistency.** At every even `VER` the index equals the store under the root as of the last committed call; read-after-write holds for the caller; other realms see a call whole or not at all. `VER` (+2 per section: one per call, more for a rehash or a rebuild) aliases only after 2³¹ sections inside one reader section.
8. **Memory reuse.** `remove` unlinks only the top inside the section; the subtree is unreachable and retired later in 4096-entry slices on a macrotask (one entry per step, a child tombstoned and cut from its removed parent's list or a childless entry released: a wide directory spans slices; each slice schedules the next), or one slice at once before the buffer would grow: `rm -rf node_modules` + reinstall reuses blocks. Until retired, removed entries count as live (a rehash sizes for them). Blocks: power-of-two words, free lists per size. Table rehash (cap ≥ 4 × live): by the insert that would pass ½ load, inside its section (readers ask the owner meanwhile), or in one section of its own while the mirror is off (`cover`/`resync`). Sections never nest (`begin` inside one throws).
9. **Off and back.** `STATE` 0: before `cover`, after `uncover`, the store throws other than ENOENT/ENOTDIR/ELINK or cannot be followed (lists a name its `lstat` misses), or `grow` refused (reservation spent: checked before growing, so the buffer never outgrows its view; memory refused: `MirrorFull`). Back on: next `cover`/`resync` of a tree that fits, or a call on the root or above (a root covered before the store holds it comes on when created; while off, each such call retries the rebuild). Off = main's RPC path, never a throw.
10. **Buffer before store** (`mirrorBuffer()`, exported). The list of buffers Workers inherit is fixed at owner start; a store may appear later (the npm image, first use per project). A buffer from `mirrorBuffer` is all zero: off, every reader call asks the owner. `new ShmMirrorPublisher(store, { buffer })` attaches to it; after `uncover` another publisher (the next project's store) may cover in the same buffer; one covers at a time (a second `cover` throws until the first uncovers; an uncovered one writes nothing more: turning off drops its queued retirement; one buffer object per memory, a structured clone is not guarded). A writer's view follows the buffer's length, which another writer may have grown. Every writer continues the buffer's own `VER` (each section from the value it reads there), so the count only grows across rebinds; `cover` restarts with `STATE` 0 and a new `GEN`, so no reader sees two stores in one answer. Chosen over a publisher bound to a store after construction: the publisher keeps one store for life, the buffer only outlives it.
11. **Hosts without shared memory or growable SAB** (`mirrorSupported()`, exported: no-COI, isolate host, browsers before growable SAB, ADR-0469 tiers without it) → no mirror, main's RPC path: the caller checks `mirrorSupported()` before `mirrorBuffer()`/`new ShmMirrorPublisher` (they throw `TypeError` naming the check). The modules read `SharedArrayBuffer` only when called: they load where it is absent.

### Limit: 64 MiB

~190 B per entry (node_modules-like tree, Node 24): 100k entries = 18 MB in a 32 MiB buffer, 300k on, 357k at the limit → off. A reservation commits nothing (Node 24: sixteen 64 MiB reservations +0 MiB RSS; 16 × 1 MiB touched +16; one grown to 64 MiB and touched +63). Why not 1 GiB: the reservation itself slowed the owner (Chromium, write generator, wrapper with nothing published: 4.15–4.38 s vs 3.6–3.8 without; 64 MiB: 3.73–3.79) — V8 accounts it as external memory → more GC. A buffer never shrinks: after `rm -rf` it keeps its peak.

Declared limits, each a fall back to RPC, never a wrong answer:
- ≤64 stat shapes per generation; a shape with >10 numbers is interned but opaque (its entries ask the owner), and counts toward the 64.
- At the reservation's end, one 4096-step retirement slice runs before `MirrorFull` (off until `resync`), even with more queued.
- A torn `readdir` walks at most `buffer words / 32` siblings (names ≤64k units each) before its closing `VER` check discards it.
- Links: Memory and OPFS's replica layout hold them (both in the fuzz); OPFS's per-file layout has none (`NotImplementedError`).

### Costs

- Owner per mutation (Chromium, generator, measured through the owner's view before this cut): median 20 µs, mean 22.5 (log design 35–40). Of it: ~2 `lstat`s × 4.8 µs (store alone 3.4), writer 6.3 (template 2.1), walk 2. The `lstat`s are the floor of an eager publish; not reduced further. Node 24, `MemoryFsSync`, 10 names deep, on the publisher (store alone): a write 7.7 µs (1.9); `rm` of a file 16.4 (1.8); a failed `rmdir` of a 21k-entry tree (`fs.rm -r` tries it first) 14.0 (5.5); `rename` of a directory of 1 000 files, O(1) relink, 19.1 (2.2).
- A call on the root itself (`touch .`, `mkdir -p` of it, a failed write to it) rebuilds the index: 134 ms at 40k entries (Node 24), readers on RPC meanwhile.
- Pauses (Node 24): worst single mutation 7–8 ms (table rehash at 32k entries); `cover`/`resync` (project open, a rebind) is a full walk: 124 ms at 40k, 280 ms at 100k; `rm -rf` of 100k: 0.35 ms on the call path.
- Declined: deferring the stat refresh to an idle turn (stale marks). Measured: stale hits 0.03% of metadata calls (install), 0.25% (pnpm), but the owner gets an idle turn ~0.1 ms after nearly every mutation, so the refresh moves the work, not reduces it; refresh-on-demand turns 24.7k generator reads back into RPC.

### Not done

Contents (`readFile*`) and every mutation stay on RPC; no waiting on the writer; nothing persisted across reloads; nothing outside the active project's container.

### Trust model (wiring, #1004)

- Owner: publisher held in `OwnerVfsAuthority#fs`; buffer handed to `inheritVfsMirror` (kernel internal entry) at owner start, before any guest code.
- Kernel: `inheritVfsMirror(buffer | null)` — first call per realm wins, no getter; the buffer leaves a realm only inside a spawn spec, like `syncRing`.
- Guest realm: pre-entry hook takes it from the spec, locks the setter, keeps it module-local; Node entry, `worker_threads` and the dev-server child wrap the relay with `mirrorReads`; the reader keeps its views in `#private` fields. No property path from `globalThis`/`fs`/`process`.
- Guest **can** read through the mirror what it may read over RPC anyway; **cannot**, as an ordinary program, obtain the buffer, write metadata others read, or mutate without the owner.
- Declared (guest-replaced intrinsics, same bar as `syncRing`): replacing `Worker.prototype.postMessage` before a spawn sees the spec, buffer included, and could write fake metadata other Workers of this project read. Contents and mutations stay owner-checked.

## Open (parked for 2b, cross-review round 3 on cac996e4f)

This branch (`t3/speed-vfs-mirror-store`) keeps the write-following publisher; layer 1 (#1036) ships only the snapshot. Before 2b ships it, settle:
- A store call that throws other than `VfsError` (a `RangeError` mid-`rmSync`) can leave the store disagreeing with itself (`readdir` vs `lstat`): candidate defense, such a throw turns the mirror off until `cover`/`resync` (the reverse case, `lstat` sees a name `readdir` lacks, is not cheap to detect).
- `#after` while off: no retry of the rebuild when the last `#reset` stopped on `MirrorFull`/`Unfollowable` (today each call at or above the root re-walks: 1.3 s per call at 400k entries, and grows the buffer); a root created by a call below it (`mkdir -p root/x`, cp, `rm -rf root && mkdir -p root/src`) should come on.
- Wide-directory writes are quadratic: each insert refreshes the parent's stat and `MemoryBackend` counts `nlink` by walking children (20k files: 1316 ms vs 25 ms). Store fix, prerequisite of 2b.
- Rows: a rename from inside the root to outside (mutant "dst only" passes today); the SAB scanner must call getters (fixed on #1036).
- A failed rename/cp onto a large directory rebuilds its subtree (`fresh`) though nothing changed.
- OPFS `rmSync` mid-recursion: `docs/backlog/vfs/opfs-sync-rm-throw-mid-recursion-leaves-unlisted-subtree.md` (≈6 500 deep fails on the default Node stack).

## Consequences

- Metadata reads inside the project container cost one in-place walk from a process's first call, up to the limit.
- Owner pays two read-backs + a short section per mutation.
- Owner gone: readers keep the last committed state (the store cannot change without it).
- Found, not fixed here: `vfs/opfs-sync-rm-root-leaves-listed-orphans` (turns the mirror off until the next `cover`), `vfs/cp-from-root-into-subtree-copies-before-einval`; `MemoryFsSync` restamps a directory on overwrite (`runtime-js/fs-generated-sequence-divergences-from-node`).
