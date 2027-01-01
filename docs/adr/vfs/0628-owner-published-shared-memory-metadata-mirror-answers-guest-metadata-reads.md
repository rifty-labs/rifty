# ADR 0628: Owner-published shared-memory metadata mirror answers guest metadata reads

Status: Accepted
Date: 2026-12

> TL;DR: with shared memory the Workbench owner publishes a store's subtree into one in-place shared index (entries keyed by parent + name, one growable SAB ≤ 64 MiB, one writer, one version word); each guest Worker answers `exists`/`stat`/`statOrNull`/`lstat`/`readdir`/`readlink`/`realpath` under it by walking it in place. A snapshot: published whole at `cover`/`resync`, never following a mutation. Since 2026-12-29 the files' bytes too (§File bytes). Every other call, and every call it cannot answer exactly, stays on sync-RPC. Layer 1 (`packages/vfs/src/mirror`) = structure, publisher, reader; first caller = 2a (the npm image: immutable after mount).

## Context

npm installs and module resolution are dominated by metadata calls; each is one sync-RPC round trip to the owner (ADR-0011). All mutations stay on the owner (`mutationGuard`, `EROFS`, install trust).

Measured (Chromium 148, `npm install express`, per-call medians): metadata RPC `statOrNull` 80 µs, `lstat` 100, `stat` 120, `realpath` 85, `readdir` 90; 170–445 µs in `npm run` children on a busy owner. From shared memory: 5 µs.

Mechanism sweep (`fault-classes.md` §Class-kill): repo has SAB request/reply rings (ADR-0084), no single-writer/many-reader shared state. New mechanism.

## Decision

1. **Layout** (`layout.ts`). One growable `SharedArrayBuffer` (1 MiB initial, `maxByteLength` 64 MiB), fixed-length `Int32Array` views recreated after `grow` (length-tracking views: 4–5× slower reads). Header `VER`, `STATE` (1 = answer locally), `ROOT`, root path text, `TABLE`, `CAP`, `GEN`. Table: `CAP` (power of 2) slots `[hash, entry]`, key = (parent entry, name), FNV-1a over parent + UTF-16 units, linear probing, load ≤ ½. Entry (32 words): kind, parent, first child, next sibling, name, link target, stat template + ≤ 10 float64 numbers. Texts are UTF-16 code units (lone surrogates kept; no encoder). Bump allocation, nothing freed: a restart starts over.
2. **Stat encoding.** The `lstat` as the RPC encodes it: per-shape JSON template (`template.ts`, `JSON.stringify` order, numbers cut out; ≤ 64 shapes per generation, interned once) + the numbers in binary. The reader rebuilds the text and `JSON.parse`s it inside its section: answers equal the RPC's by construction. No shape / > 10 numbers / > 64 shapes → entry opaque, its stat asked of the owner.
3. **Every buffer access is an `Atomics` op**, both sides; a file's bytes excepted (§File bytes: why the version check is sound on ARM64 too).
4. **Writer** (`ShmMirrorPublisher(store, { buffer })`, not an `FsSync`: reads the store, never wraps it). `cover(root)` / `resync()`: `STATE` 0 and `VER` +1, then `GEN` +1, the index rebuilt from the store's subtree (`lstat`/`readdir`/`readlink`, depth-first), then `STATE` 1 and `VER` +1. The index is written only while `STATE` is 0 and never while 1. `uncover()`: `STATE` 0, `VER` +1.
5. **Claim.** Answers under `root` equal the store's as of the last `cover`/`resync`. A store that changes after it is the caller's error: the caller covers only a tree with no writer after the cover (2a: the npm image after mount), or resyncs after each change. A `cover` is one synchronous call on the owner: no owner mutation interleaves it; another writer on the same backend (a second realm on one OPFS directory) is the same caller's error. Where the owner answers through an overlay that differs from the store, the caller covers only a root under which it answers as the store (readers ask the owner outside it).
6. **Reader** (`client.ts`, template pieces cached per `GEN`, kept only from a section whose `VER` held). Section: `STATE` ≠ 1 → owner; walk; `VER` again, by `Atomics.add(VER, 0)` (§File bytes): equal → answer, changed → retry once, then owner. Any throw inside (a `RangeError`, a `JSON.parse` of torn text) = torn section, never surfaced; every offset/length is bounds-checked, every loop bounded by `CAP`/buffer length; no `Atomics.wait`, no spin. Errors are built after validation. A buffer shorter than the header → owner.
7. **Absent ≠ ENOENT unless authoritative.** Owner when: path outside the root, not normalized (empty, `.`, `..` names), containing NUL, or not well-formed UTF-16 (a lone surrogate: a binary request carries the path as UTF-8, U+FFFD); an opaque stat. Authoritative: a miss under a published directory, the root's included (`ENOENT`); a file on the way (`ENOTDIR`); a link on the way (`ELINK` at its prefix, as the raw store: links are resolved above it); `readlink` of a non-link `EINVAL`. `readdir` sorts by UTF-16 code unit (every store's order).
8. **Off.** `STATE` 0: before `cover`, after `uncover`, a root not a directory reached through directories, the store throws or cannot be followed (lists a name its `lstat` misses), or the tree does not fit (reservation spent: checked before growing, so the buffer never outgrows its view; memory refused: `MirrorFull`). Back on: the next `cover`/`resync` that succeeds. Off = main's RPC path, never a throw.
9. **Buffer before store** (`mirrorBuffer()`, exported). The list of buffers Workers inherit is fixed at owner start; a store may appear later (the npm image, first use per project). A buffer from `mirrorBuffer` is all zero: off. `new ShmMirrorPublisher(store, { buffer })` attaches to it; after `uncover` another publisher may cover in it; one covers at a time (a second `cover` throws until the first uncovers; one buffer object per memory, a structured clone is not guarded). Each writer continues the buffer's own `VER`/`GEN` and follows its length (another writer may have grown it): no reader sees two stores in one answer.
10. **Hosts without shared memory or growable SAB** (`mirrorSupported()`, exported: no-COI, isolate host, browsers before growable SAB, ADR-0469 tiers without it) → no mirror, main's RPC path: the caller checks `mirrorSupported()` before `mirrorBuffer()`/`new ShmMirrorPublisher` (they throw `TypeError` naming the check). The modules read `SharedArrayBuffer` only when called: they load where it is absent.

### Limit: 64 MiB

Measured before file bytes (an entry takes 8 B more since, and the bytes): ~165 B per entry (node_modules-like tree, ≥ 100k entries, Node 24): 100k entries = 16.5 MB, ~400k at the limit → off. A reservation commits nothing (Node 24: sixteen 64 MiB reservations +0 MiB RSS; one grown to 64 MiB and touched +63). Why not 1 GiB: V8 accounts the reservation as external memory → more GC (Chromium, write generator: 4.15–4.38 s vs 3.6–3.8 without; 64 MiB: 3.73–3.79). A buffer never shrinks.

Declared limits, each a fall back to RPC, never a wrong answer: ≤ 64 stat shapes per generation (a shape with > 10 numbers is interned but opaque, and counts); a name, link target or template over 64k code units (`MAX_TEXT`); a torn `readdir` walks at most `buffer words / 32` siblings before its closing `VER` check discards it; OPFS's per-file layout has no links (`NotImplementedError`).

A store whose `readdir` omits a name its `lstat` finds is published as listed (ENOENT where the store's `lstat` answers): OPFS after an `rmSync` that threw mid-recursion (`vfs/opfs-sync-rm-throw-mid-recursion-leaves-unlisted-subtree`, a store bug on main).

Cost: `cover`/`resync` is a full walk, readers on RPC meanwhile (Node 24, `MemoryFsSync`): 180 ms at 40k entries, 365 ms at 100k, 1.45 s at 400k.

### Parked: the write-following publisher

A publisher that wraps the store as an `FsSync` and publishes each mutation before it returns (O(1) rename relink, retirement, block reuse) is parked on branch `t3/speed-vfs-mirror-store` for 2b (the project tree, written while guests read). Why not here: 2a's tree has no writer after mount, so that path has no caller in what lands; three review rounds found every gap in it (a non-`VfsError` throw, retries while off, quadratic wide-directory writes in `MemoryBackend` — a store fix 2b needs first, rename out of the root, a failed rename/cp rebuilding a large subtree, OPFS `rmSync` throwing mid-recursion). Its open list sits in that branch's copy of this ADR.

### File bytes (correction 2026-12-29)

`readFileBytesSync`/`readFileRangeSync` under the root are answered from the same snapshot: a file's entry holds the offset and length of its bytes, copied in at `cover`/`resync` with the entry. No option: the one caller wants them, a tree of metadata alone has none.

- **Immutable by the claim above** (Decision 5), nothing new: the npm image's store is filled before `cover`, its only holder is the mount, which refuses every write under the root by path or handle (`npmMount.protect`, `EROFS`/`EXDEV`). One turn of `STATE`/`VER` covers entries and bytes: a reader gets both of one snapshot, or asks the owner.
- **Every look closed by a read-modify-write.** Bytes are written and copied plain (one bulk `set` each). A look, of metadata too, ends with `Atomics.add(VER, 0)`: the value it returns is the closing `VER`.
  1. Writer, around a rebind: `STATE` 0, `VER` +1, only then new entries and bytes, then `STATE` 1, `VER` +1.
  2. Why not a closing load: on ARM64 a plain read may complete after a later `Atomics.load`, which could then see the old `VER` over new bytes. A +0 before the writer's +1 is read by it, directly or through other readers' +0: every read of the look happens before every new write, it saw none. A +0 after it returns the moved `VER`: dropped.
  3. Why metadata too: a rebind may lay a file's bytes, plain writes, over what was an entry; an `Atomics` load of that word is in no order with them.
  4. No +1 is lost (both sides add atomically): `VER` counts the writer's turns exactly. Readers write this one word, by +0; the buffer is mapped writable in every Worker already, nothing checksums the header.
  5. Cost (Node 24, x64): one reader, none measurable; 8 Workers calling `exists` in a loop, 0.5 → 1.0 µs a call.
  Observed for a file's bytes, on one machine (Apple M2, Node 24.16.0, 2026-12-29): the shipped reader copies one file in a loop while the owner's thread writes over it right after its off turn, 30 s a run. 64 B: a closing load kept 7 mixed copies beside 43.0 M whole ones, the +0 none beside 41.8 M. 512 B: 3 beside 9.4 M, none beside 9.1 M. 8 B: none either way. 4096 B: none either way, under 80 k copies, too few to tell. Runs of 5 s: none either way at any size.
  Argued only: metadata (3), other ARM64 CPUs and engines. No test of the repo shows the order: x86 does not reorder loads, and every row is shorter than the 5 s that showed nothing on the M2 (the rebind row there: 0 red of 200 with the +0, 0 of 200 without); `mirror.test.ts` asserts the order of the operations.
- **Fit**: the image is 13.1 MB decoded (its index and analysis table, not mirrored, included), of 64 MiB. A tree whose bytes do not fit, or a file the store cannot read → off whole, as for entries: metadata RPC again too.
- **Memory**: one more copy of the image per owner that mounted it (the buffer grows 1 → 16 MiB, 12.8 MB used), none per guest; `cover` 14 ms, 6 without bytes (Node 24). The owner's copy stays the authority: it never reads the buffer back.

### Not done

An open file (`openFileSync`: its reads go by handle) and every mutation stay on RPC; no waiting on the writer; nothing persisted across reloads.

### Wiring and trust model (#1004)

- Covered root: the npm image only — `<guestPrivateRoot>/usr/local/lib/node_modules/npm`, a guest's `/usr/local/lib/node_modules/npm`. One publisher over the image store (`owner-npm-image.ts`), `cover` once when the image mounts (a project's first shell line), after the fetch has built the image store completely; `uncover` at project close. Nothing writes the image store between `cover` and `uncover` (a snapshot, Decision 5): its only holder is the mount, which refuses writes (`EROFS`/`EXDEV`). Inventory: a writer added there is not seen by the publisher. Before the mount, after a close, after a failed/aborted fetch: off, the owner answers. The overlay's merged parents and `bin/npm[x]` stay the owner's. Project and home stores: next PR.
- Owner: one `mirrorBuffer()` at start when an npm image is configured and `mirrorSupported()`, else none (main's path); handed to `inheritVfsMirrors` (kernel internal entry) before any guest code; the only object handed out.
- Kernel: `inheritVfsMirrors(buffers)` — first call per realm wins, list copied and frozen, no getter; buffers leave a realm only inside a spawn spec (`vfsMirrors`), like `syncRing`.
- Guest realm: pre-entry hook takes the list from the spec, passes it on to the realm's spawns (every child: `child_process`, `npm run` scripts, `worker_threads`), keeps it module-local; the Node entry — every realm whose guest view reaches the image root — wraps the relay with `mirrorReads` per buffer (the dev-server child's view has no `/usr/local` mount: no wrapper); the reader keeps its views in `#private` fields. No property path from `globalThis`/`fs`/`process`.
- Guest **can** read through the mirror what it may read over RPC anyway; **cannot**, as an ordinary program, obtain the buffer, write metadata others read, or mutate without the owner.
- Declared (guest-replaced intrinsics, same bar as `syncRing`; `runtime-js/post-guest-paths-use-replaceable-intrinsics`): replacing `Worker.prototype.postMessage` before a spawn sees the spec, buffer included, and could write fake metadata other Workers of this project read; the reader's live `Atomics.load`/`Atomics.add`/typed-array/`apply` reads change the guest's own answers. File bytes are under the same bar since 2026-12-29: such a program could change the npm code other Workers of its project run. That is no authority it lacks: it already writes what npm runs for the user (`.npmrc` `node-options`/`script-shell`, the project's scripts and `node_modules`), as a program on Node may rewrite a user-owned npm. A captured `postMessage` in the kernel alone would not close it (the reader's live `Atomics.load` is handed the view). The owner's image and every mutation stay owner-checked; the next `cover` rebuilds from the owner's copy.

## Consequences

- Metadata and file reads under a covered root cost one in-place walk from a process's first call, up to the limit.
- Owner pays one full walk per `cover`/`resync`, nothing per mutation.
- Owner gone: readers keep the last published snapshot.
