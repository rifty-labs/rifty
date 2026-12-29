# Changelog

- `FsSync.assertLinkable?(existing, newPath)`: a store of several mounts throws its own refusal of `link(2)` there (`EXDEV`); `hardLink` asks it once the walks hold and the new name is free, then answers `EPERM` as before.
- `countWrites`, `setWriteCount`, `writeCount` in `@riftydev/vfs/internal`: how often a store was written, whoever wrote (ADR-0701).
- OPFS replica: setting the time of a directory right after a change inside it no longer makes everything below it unsaved; both are saved together.
- `fsync` of a directory is `EIO` when the save of an entry in it failed; it answered success.
- On a Workbench install retry the OPFS replica can save refused paths again, including removals, without changing live files or timestamps.
- `initializeBackend(opfs, options, onAdmission, dirs)` (internal): directories a replica opens with where it restored nothing at their paths. Opening writes nothing.
- Breaking for custom backends. `Vfs` now requires asynchronous `symlink(target, path)` and `readlink(path)`. Memory and the OPFS replica store links. Per-file OPFS rejects creation with `NotImplementedError('opfs.files.symlink')`.
- OPFS replica: `syncFile` (fsync) on a store with nothing unsaved answers in the call and forces no commit; the writes before it go in the next spaced batch, an install hold notwithstanding (ADR-0682). After a failed save it waits for the drain before it, as the `files` layout, `EIO` for the file or a directory above it.
- OPFS replica: the paths a failed batch lost, when a sync request covered one of its ops, go again with each next batch until one lands, so the writes after the sync never land without them (ADR-0682 §4); after `k` refused commits in a row the next spaced batch waits min(100 ms · 2^`k`, 3.2 s).
- `OpenFile.syncFile(now)`: a caller that cannot wait (a realm's own `fsyncSync`) takes the replica store's answer in the call — `EIO` for a failed path, else the spaced batch — while a failure stands.
- An exclusive create (`wx`, `COPYFILE_EXCL`), a rename and a hard link ask the store once for a path's directory instead of once for every directory above the name, when no link is on the way (in a guest: an exchange with the owner each). Answers unchanged.
- No-COI Worker: rifty's own OPFS reads and hashes no longer count as the running program's pending work.
- **Breaking:** `FsSync` gains `openFileSync(path): OpenFile`, the open file itself: it stays that file through a rename, a rewrite, an unlink and another file at its path; without a name it lives in memory until the last `closeSync`, never persisted.
- `writeFileSync` over an existing file changes it in place in the memory stores: open files see the write; bytes read before it stay as they were.
- Saving a large tree to OPFS no longer holds the thread for its whole encoding, and copies the bytes of a full save once.
- The entry of a path socket: `FsStat.socket`, `VfsErrorCode` `'ENXIO'` (ADR-0660).
- A replica async read (`asyncVfs()` after `initBackend({ namespace })`: `readFile`, `stat`, `readdir`, `exists`) sees the sync writes made before it: it waits, bounded by the report timeout, for a pending write at its path or above (`readdir`: or directly inside; a directory's `stat` takes its mtime from the live tree instead). An embedder's `new Shell({})` runs `git add` right after `git init` instead of `fatal: not a git repository` (ADR-0643 §7). A pending direct child (the install stamp's demote, the last bin shim) makes neither the no-COI installer's `mkdir -p` check wait nor a cached install write.
- OPFS replica batch admissions are spaced 100 ms apart (ADR-0643): an idle drain admits ready writes as before (a microtask) unless a batch was admitted less than 100 ms ago — then 100 ms after it (at once at 4096 ops or 16 MiB of capture), and every barrier (`flush`, `fence`, `syncFile`, `persistMutation`, `closeAll`) admits what came before it at once. Same `.rifty-replica-v1` format; a write inside the spacing is admitted into a commit when 100 ms have passed since the last admission, on the realm's timer (or when the commit then running lands, if later), and a kill before it lands reopens at the last committed prefix. The replica drain's spacing timer and batch watchdog run on the realm's own clock (timers and `performance.now`, taken when the module loads), never a guest's: a no-COI invocation's end no longer retires the watchdog, and a runtime Worker's exited guest no longer drops them.
- `normalizePath` answers an already-normal absolute path without splitting it, and the memory backend resolves a path by walking its segments in place; same results and errors (`ENOTDIR`, links mid-path).
- Changed: `lstat`/`stat` of a directory in OPFS storage no longer looks at each of its entries; the
  store counts subdirectories (`nlink`) as they come and go.
- Fixed: when the disk had no room for the stored tree and a read found a damaged segment meanwhile, the
  save was reported clean. It is now reported refused; the next save repairs the tree (ADR-0425).
### Changed

- `parseInterpreterLine` is rewritten from observed behaviour. Its answers are the same.
- Fixed: OPFS storage of a Workbench rewrote the whole project tree at every 64th save, however small
  the save. It now writes the tree when replaced and deleted files take as much as it does (at least
  4 MiB), after 256 saves, or to repair a failed save. A small save still goes on when the disk has no
  room for the tree; a save the disk refuses can be reported up to 1 s later. Stored projects open as before (ADR-0425).
- Hardening: `MemoryBackend`, `LayeredFsSync`, `links.ts`, and `path.ts` route internal `Map`/`WeakMap`/`WeakSet`/string operations through load-time primordials without `String.prototype.split`, brand `FileNode`/`DirNode`/`LinkNode`/`StatMeta` with private fields and frozen `null` prototypes, release ADR-0576 `#room` on `describe()` hand-outs, copy streamed chunks in `MemoryVfs.openReadable`, add `copyOnReadFs` + `consumeOwnedReadBytes` for single-copy isolation in untrusted isolates, reject `'/'`-bearing entry names and non-`Uint8Array` file data, and add cycle/brand guards in `describe-tree.ts` (ADR-0626).
- A directory's `mtime` follows its entries on every store, as Linux: set by `mkdir` and by an entry created, removed or renamed in it. On OPFS it was always `0` (`fs.statSync(dir).mtime` read 1970), in memory a write to an existing file moved it too. Without a stored time (a project saved by an older version), a path reads as the time the store was opened; the stored format is the same.
- Metadata mirror (ADR-0628): `ShmMirrorPublisher(store, { buffer })` publishes a store's subtree whole into one in-place shared index (growable `SharedArrayBuffer`, ≤ 64 MiB) at `cover(root)`/`resync()`, never following a mutation; `mirrorReads` answers `exists`/`stat`/`statOrNull`/`lstat`/`readdir`/`readlink`/`realpath` under the covered root as that store was at the last cover/resync, handing every other call, and any it cannot answer exactly, to the owner; `mirrorBuffer()` makes a buffer before its store exists (off until a publisher covers a root in it; rebindable after `uncover`); `mirrorSupported()` says whether the host has growable shared memory (the entry loads without it). Internal entry only; not wired into Workers yet.
- `initializeBackend(opfs, options, onAdmission)` (`/internal`): the first argument is the realm's OPFS storage, `opfsStorage` from the new `@riftydev/vfs/internal/opfs` (unstable, like `/internal`; also `installOpfsFs`, moved from `/internal`); left out (`undefined`) = memory with the reason "OPFS storage is not in this sandbox: add the 'opfs' capability" for no options, `StorageCapabilityError` (`ERR_STORAGE_CAPABILITY`) of that text for any request but `ephemeral`. `/internal` links no OPFS code and now also carries `.`'s path, error, mirror, interpreter-line and mutation-guard values. Public `initBackend()` and `detectVfsBackend()` unchanged.
- The OPFS drain watchdog is cleared by the `clearTimeout` current when it was armed: a runtime that installs Node's timers in between no longer leaves a spurious persistence timeout 30 s on.
- OPFS flush progress over a replica batch is one count per committed batch, not one per operation; a failed or watchdog-released batch still advances nothing.
- Apply single-owner chown metadata changes in one store operation through symbolic links and worker relays.
- The SDK can discover a linked Node entry’s real path in the same lookup as its stat.
- Mutation guards can admit paths inside a directory after a command resolves its targets, preserving the directory entry.
- `@riftydev/vfs/internal/pure` (unstable, like `/internal`): path helpers and storage-option validation without the backends, for code a page loads eagerly.
- The internal link view now handles `create`, `unlink`, `rmdir`, `rename` and `lookup` on `AskedPath`. `makeParents` creates missing parents in walk order so later links can reach them. These replace `refuseDirectoryCreate` and `landing`.
- `create` reports `EISDIR` for directory targets, including links resolving to the root through `..`. Store failures such as `EPERM` and `EIO` propagate. The string-based `writeFileSync` keeps its root-only error mapping.
- `rename` walks both parents before checking the final names, then moves the entries in the resolved directories. The shell's string-based `renameSync` keeps its existing diagnostic order.
- `askedPath(raw, cwd)` (`@riftydev/vfs/internal`): what a path asks for, read once as Linux's walk reads the string — `entry` (a `..` after a name kept, a final `.` kept), `path` (`/.` added after a final name followed by `/`: a directory, its link followed), `slashed`, `name` (the final component typed: root, `.`, `..`, a name); the empty path is `ENOENT` (was: the cwd). Every consumer takes it instead of cutting the path itself.
- The link view: a realm view (Workbench owner reads) keeps a link target's trailing `/` or `.` (was: dropped, a link to `a.js/` landed on the file; now `ENOTDIR`, as Linux); `refuseDirectoryCreate` (a create through a final link whose body names a directory: `EISDIR`, one 40-link walk; moved from runtime-js); `landing` (Node's `mkdir -p dirname(p)` then `open`, one walk: 40 links across the whole path); `writeFileSync` of the root is `EISDIR` where a store answers `EINVAL` (the memory store), any other refusal the store's (a closed OPFS store's `EPERM`); a path ending `/.` whose directory the store reaches with no link and no `..` costs one store `stat` (was a walk of `lstat`s).
- Symbolic links and permission bits (ADR-0596): stores keep link nodes and `mode & 0o7777` per file and directory and never follow a link (`VfsError('ELINK')`); `LinkResolvingFsSync` (`linkView`, installed by `setSyncMirror`) follows them as Linux — at most 40 hops then `ELOOP`, a `..` after a link physical, an absolute target in the realm's own namespace. `FsSync` gains `lstatSync`, `readlinkSync`, `symlinkSync`, `chmodSync`, `lutimesSync`, `writeFileSync`/`mkdirSync` modes; `Vfs` gains `chmod` and `VfsStat.mode`; the async view walks links as the sync one (a `..` after a link physical, a final link followed only where the call follows it); `FsStat`/`VfsDirent` report `isSymbolicLink`, `FsStat.mode`.
- The OPFS replica layout persists links and modes; a replica stored before reads with 0o644 files and 0o755 directories. The per-file layout keeps modes in memory (sync and async surfaces alike) and refuses `symlink` (`opfs.files.symlink`).
- Default modes are Linux's under umask 0o022: files 0o644, directories 0o755 (were reported 0o666/0o777).
- `LinkResolvingFsSync`/`linkView` take a `realm` option and `mountedLinkRealm(mounts)`: links under a store directory written in another namespace (a Workbench guest's) are read there and mapped back. The per-file OPFS async `chmod` keeps bits in memory (was `NotImplementedError('opfs.vfs.chmod')`), so npm-client installs there again.
- `LinkMount.reserved`: names under a mount its realm does not show answer `ENOENT` when a path reaches them through a link of that realm (`LinkRealm.hides`). A target's leading `..` at `/` stays at `/`. The async view's `exists` answers `false` through a link loop, as `existsSync`.
- A call whose path has `..` after a link and a missing name after the last `..` (`mkdir -p lc/../new/dir`, a new file) reaches the physical place (was `ENOENT`).
- `syncMirror()`/`asyncVfs()` return the link views, no longer the installed store: `instanceof OpfsFsSync`, `flush()`, `closeAll()` go through `syncStore()`, now public (was internal).
- `writeFileRangeSync`/`readFileRangeSync`/`syncFile` through a link reach its target.
- An OPFS replica `chmod` to the bits a node already has persists nothing (was: a record rewrite on every repeat install's bin `chmod`).
- The link view's `mkdirSync`/`mkdir` with `recursive` through a dangling link (or a loop) is `ENOENT`, never the target made.
- `rename` through the link view (memory and OPFS stores) as `rename(2)`: a link named by one path and on the way of the other is replaced on that way only (was: `rename("dir/link/f", "dir/link")` `EISDIR`); a final `.`/`..` `EBUSY`; the target an ancestor of the source `ENOTEMPTY`; `rename(missing, missing)` `ENOENT` (was a no-op).
- The link view's `cpSync` walks a directory itself, entry by entry, so a link already in the destination tree is written through, as a copy onto a link is (was: the store's walk failed on it).
- OPFS replica: renaming a link, a directory holding links, or a link over an existing file persists the link at its new path. Was: until the next compaction a reload lost the renamed link (and every link under a renamed directory) and, for a link renamed over a file, brought the replaced file's old bytes back.
- Replica layout: the async view's `stat` reports `mode` (the committed record's bits, also after reload); was absent.
- One path walk follows at most 40 links, a `..` after a link included (the links before the `..` and after it shared one count; was: a fresh 40 after each `..`).
- The link view takes a final `.` and a link target ending in `/` as naming a directory: the name before them followed and required to be one (was: the name itself, a link or a file). A realm view's `canonical` not yet (`backlog/vfs/one-path-walk-for-consumers`).
- `joinPath` takes no `RegExp` method (a guest may replace them).
- `LINK_HOPS` (40) exported.
- `parseInterpreterLine(bytes)` → `{ interpreter, argument } | null`: a file's `#!` line as Linux reads it (256-byte buffer, spaces/tabs stripped, `\r` kept, the rest ONE argument); `isNodeInterpreter(line)`: an absolute `…/node` interpreter only — the `env node` / `env -S node …` forms are read by `@riftydev/shell`'s `envForm` (`executable-file.ts`).
- `parseInterpreterLine`: a line with no newline in 256 bytes ends at byte 255 (Linux's terminating NUL); `splitEnvArguments` exported (GNU env `-S`'s words).
- `parseInterpreterLine` ports `load_script` step by step: a line without a newline keeps its trailing spaces, a separator before the file's end is an empty argument (`argument: ''`; none is `null`), an interpreter ending at byte 255 of a 255-byte file is not cut.
- `FsSync` gains `writeFileRangeSync(path, data, position | null)` (in place into a doubling buffer on Memory, Layered and OPFS `replica`) and `syncFile(path)` (`undefined` where nothing persists; OPFS: a promise of the drain, `EIO` on a failed persist). `readFileRangeSync` returns a copy on the in-place stores. A zero-length range write changes nothing.
- `MemoryFsSync.describe(visit)` (internal entry): every entry pre-order, siblings in code-unit order, each reached from its parent — `LayeredFsSync.describe`'s explicit nodes, a directory naming its children.
- Copies of file bytes (the write cache, `copyFileSync`, `cpSync`, snapshots) are explicit copies: a Buffer passed in (its `slice` a view, as Node's) no longer shares memory with the cache or another file.
- Manifest `repository`, `homepage` and `bugs` name `rifty-labs/rifty` (the repository moved there on 2026-12-06); npm provenance compares `repository` with the publishing repository.
- `LayeredFsSync` (internal): rifty's in-memory FS over an immutable template, materialized lazily by node; its state is the difference (ADR-0572).
- `FsSync.writeFileSync` documents ownership: `data` is handed over, a store may keep it (`MemoryFsSync` does, `OpfsFsSync` copies); a caller passing memory a guest still holds copies first.
- **Breaking for `FsSync` implementations:** `FsSync.readFileRangeSync(path, position, length)` (required, ADR-0576): exactly the bytes `[position, min(size, position + length))`, empty at/after EOF, errors as `readFileBytesSync`; `MemoryFsSync` a view of its store, `OpfsFsSync` a view of its authoritative content cache (not the disk). `assertReadRange` in `./internal`. Every `FsSync` implementation must add it.
- Supply session-local inode/clock/link metadata through memory and OPFS stats for stock Node guests.

## [Unreleased]

- `MemoryFsSync.restoreStatSync(path, {mtimeMs, atimeMs, ctimeMs, birthtimeMs})`: set an entry's four times verbatim — a snapshot restore (ADR-0567); `ino` stays.

- Entry-owned session inode and creation/change clocks in FsStat; Memory/OPFS sync preserve identity on overwrite/rename and expose link count/atime (ADR-0540).

- `VfsErrorCode` gains `EXDEV` (rename across mounts, ADR-0531).

- Observe native replica admission before hydration; retain actual contention cause on occupied guard expiry without changing wait/fallback semantics (ADR-0486).

- Require createWritable before paired OPFS admission; identify native root acquisition failures with preserved cause (ADR-0476).

- Treat a first HEAD created but never closed as uncommitted storage; fresh replay stays empty without a false corruption diagnosis.

- Preserve layout diagnosis for internal boot composition while keeping the public backend-string result (ADR-0432).

- Preserve settled subtree failure scope across later entry reports; provisional timeouts still heal on real success (ADR-0429).
- Retain native readers through compaction/close and keep detected corruption repair pending across unrelated appends (ADR-0429).

- Wait for actual native guard release during busy-Worker replacement, bounded by the captured I/O budget; close late grants (ADR-0428).
- Persist configured Workbench/SDK storage as validated OPFS segments with one physical writer, batched drains and crash-safe compaction (ADR-0425).

- Expose EROFS for host-configured readonly project files; runtime Node errors retain errno -30.
- Accept optional native-root/persistence boot configuration; share literal namespace validation with Workbench (ADR-0419).

- Preserve selected roots and operation budgets through strict single-pass preload; acquired-tree failures remain distinct from unavailable roots (ADR-0411).

### Added

- OPFS paired installation accepts a captured per-instance IO report timeout; omission keeps30s, timeout retains native lanes/path fences and late completion heals without resend (ADR-0410).

- OPFS initialization accepts a captured native root; paired installation uses the same handle for both surfaces. Conflicting async re-init rejects; omission preserves origin storage (ADR-0402).

### Fixed

- Refuse sync read/copy of indexed OPFS files without acquired content; genuine empty files remain valid. Native read failure cannot silently persist an empty replacement (ADR-0406).
- Expose scheduler/ledger-backed persistence eligibility for installer-only equality checks; pending and failed ancestors remain ineligible.

- OPFS boot uses one native traversal and shared root; concurrent initialization
  shares one retryable acquisition. Unreadable preload rejects; uncached sync
  read/copy throws EIO instead of fabricating empty bytes (ADR-0393).

- **Dedicated Workers select OPFS from sync-access-handle capability, not
  COI (ADR-0372).** `detectVfsBackend()` now uses
  `OpfsFsSync.isSupported()` as the paired-backend authority. Capable
  headerless Chromium Workers therefore persist exact bytes across reload;
  Node, main-window and missing-sync-handle realms stay memory, while OPFS
  permission/init failures remain loud.

- **Chromium `.crswap` atomic-swap temps no longer leak through the OPFS
  read surface (torn-state × Storage; born as the opfs-parallel-drain-kill
  CI flake).** `OpfsVfs.readdir` and the `OpfsFsSync` boot index drop FILE
  entries with the suffix — after a crash-reload a program sees the target
  entry (complete or the empty created-not-swapped torn state), never the
  platform's mid-op temp. Because Chromium ALLOWS user files named
  `*.crswap` (probed), the filter is paired with a loud reservation: every
  rifty create op targeting the suffix (`writeFile`/`mkdir` async;
  `writeFileSync`/`mkdirSync`/`renameSync`/`copyFileSync`/`openSync(create)`
  sync) throws `EINVAL` — a recorded per-backend gap vs real Node, never a
  silent hide. Directories with the suffix stay visible (never a platform
  artifact).

### Changed

- **OPFS write-through drain goes bounded-parallel (#256, epic
  project-open-drain-latency slice 2, ADR-0358 — supersedes ADR-0187's
  global FIFO).** `OpfsFsSync` persists through a per-path lane scheduler
  (`opfs-drain-scheduler.ts`, ≤16 active lanes): same-path order, ancestor
  gating, rm/rename subtree fences, same-dir sibling order, per-lane
  watchdog (30 s bounds ACTIVE I/O; capacity/fence wait never counts),
  drain-scoped structurally-invalidated dir-handle cache. New
  `OpfsFsSync.fence()` — real-settle barrier over everything enqueued
  (cap-queued and past-report-timeout included). `flush()` ledger/report
  contract unchanged. Real-browser acceptance: 26 811-file real
  node_modules manifest drains 3.3x faster than the same-run faithful
  serial baseline headless (41.4 s → 12.6 s), whole-tree byte-exact,
  mid-drain kill never trusts a pending stamp.

### Added

- **`OpfsFsSync.flush({ onProgress })` — real drain-progress observer (#256,
  epic project-open-drain-latency slice 3, ADR-0359).** Events-out only,
  never a scheduling input: `total` fixed at the flush call =
  |pending watermark|, `persisted` = watermark ops since settled
  SUCCESSFULLY — failure-settled and watchdog-released (timed-out) ops never
  advance it, so an unclean drain never emits a terminal
  `persisted === total`. One synchronous snapshot per qualifying settle.
  Internally, persist tasks now rethrow after recording their ledger failure
  (the scheduler's failure-settle signal); nothing escapes the scheduler and
  the `flush()` report/ledger contract is unchanged.

- Shared non-empty `VfsMutationIntent` batches and generic
  `VfsMutationGuard`/`guardVfsMutations` contract let host policy fence the
  exact real mutation without owning VFS behavior (ADR-0276).
- `VfsMutationIntent` adds the semantic `{ kind: 'replace'; path }` candidate
  scope for owner-proven content replacement (ADR-0276).

### Changed

- **OPFS persist watchdog queue lifetime (#247).** FIFO wait no longer consumes
  an operation's 30-second I/O budget. `flush()` captures a sequence watermark
  and waits for real settlement in healthy queues; a genuinely timed-out head
  reports every blocked operation dirty without reordering, and late success
  still heals the per-path ledger.

- **OPFS persist watchdog (2026-07-13).** `OpfsFsSync.flush()` now reports a
  never-settling write/mkdir/rm/rename as dirty within 30 seconds while the
  uncancellable browser operation remains on the real FIFO tail. Later flushes
  stay bounded; a late success heals the ledger and a late rejection replaces
  the watchdog record with the real failure. Per-operation ledger fences keep
  an older late completion from erasing a newer same-path timeout.

- **PR #115 root-cause round (2026-07-06): async `OpfsVfs` re-joined the
  backend contract.** Non-recursive `mkdir` on an existing dir/file (and
  `mkdir('/')`) is `EEXIST` — the final-segment `create:true` was masking it;
  `stat` now OBSERVES the `utimes` side-table (files fall back to
  `lastModified`, dirs to 0) instead of letting `utimes` succeed with no
  observable effect, and `writeFile`/`rm` invalidate stamps so a rewrite or
  recreate never resurrects an old mtime. Structural kill for the
  sibling-drift axis: new `vfs-async-contract.test.ts` runs one contract
  `describe.each` over MemoryVfs AND OpfsVfs (full fake-OPFS tree), mirroring
  what `fs-sync-strict-paths` does for the sync backends.

- **PR #115 final review path-shape fix (2026-07-06).** Async `OpfsVfs`
  directory-walk failures from `readdir`/`rm`/`stat` now name the requested
  target path, not the ancestor component that failed the OPFS handle walk.
- **PR #115 final review fixes (2026-07-06).** OPFS sync writes now bump
  `mtime` monotonically and `statSync` trusts the sync mirror's cached size
  even when a stale sync access handle is open; `mkdirSync('/existing-file')`
  reports Node's `EEXIST` on both Memory and OPFS sync backends while traversal
  through a file stays `ENOTDIR`; async `OpfsVfs.writeFile` no longer creates
  missing parent directories.
- **Absolute-only path contract (ADR-0199).** `normalizeAbsolute` (and thus every
  `Vfs`/`FsSync` entry point) throws on a relative path instead of silently
  anchoring it at `/` — the silent coercion masked missing cwd resolution in
  callers (the fs-streams wrong-file bug). cwd anchoring lives strictly above
  the VFS. Fix round 2026-07-05: the OPFS surfaces now enforce it too —
  `OpfsVfs` walked raw relative paths via `segments`/`dirname` (implicit
  rooting) and `OpfsFsSync` normalized without asserting; a relative missing
  path could even spin `assertNoFileAncestor` forever (`dirname('foo')` → `'.'`
  → `'.'`…). Guard: `fs-sync-strict-paths.test.ts` relative-rejection suite
  over both backends + the async `OpfsVfs` surface.
- **Backend errors name the TARGET path and distinguish ENOTDIR.** Traversal
  through a file is `ENOTDIR` (never a silent miss→`ENOENT`), `rm force`
  suppresses only `ENOENT`, and `writeFile`/`mkdir`/`rename`/`copyFile` errors
  carry the full target path instead of the parent — identical semantics in
  `MemoryBackend` and `OpfsFsSync` (guard: `fs-sync-strict-paths.test.ts`,
  Node truth: parity case `fs/error-shape-errno-syscall`).
### Fixed (PR #107 round 20)

- **Rename persistence heals destination ancestor failures.** A successful
  rename write to `/dst/file` now clears stale mkdir failures for `/dst` and
  its ancestors, so a durable moved tree is not misreported as torn.

### Fixed (PR #107 round 19)

- **The persist-failure ledger heals ANCESTOR dirs on a descendant persist.** A
  successful write-through (or mkdir) now clears any stale ancestor mkdir
  failure — a persisted descendant proves the whole parent chain exists on disk:
  `OpfsVfs.writeFile` can only succeed once that chain is present, and mkdir
  creates it explicitly. The old entry no longer described a divergence yet
  still made a durable tree look torn and wrongly skipped/revoked its install
  stamp.
- **A rename whose SOURCE is already gone (`NotFoundError`) heals its
  destinations.** The source removal now treats already-gone as a successful
  removal (same rule as `rm`) instead of recording every durably-written
  destination as a bogus `rename` failure.

### Added (PR #107 round 18)

- **`PersistFailureReport.anyFailure(predicate)`** — a FULL-ledger query
  (OpfsFsSync backend). `failures` is only a SAMPLE, so a durability gate that
  scans it can miss a torn-tree path when foreign failures fill the first
  `PERSIST_REPORT_SAMPLE`; `anyFailure` asks the whole ledger.

### Fixed (PR #107 round 15)

- **The persist-failure ledger heals on structural ops.** A durably-removed
  subtree (recursive `rm`, or the source side of a fully-persisted rename)
  clears every ledger entry beneath it, and a rename's destination write heals
  its path — disk and mirror agree, so the old entries no longer describe a
  divergence. Stale entries used to make a durable tree look torn forever,
  wrongly skipping/revoking install stamps.

### Added

- **Persist-failure ledger — `flush()` reports swallowed OPFS failures
  (ADR-0187 Corrected).** `OpfsFsSync` records every failed write-through /
  mkdir / rm / rename persist per path (a later successful persist of the same
  path heals its entry; an `rm` hitting `NotFoundError` counts as success —
  disk already agrees). `flush()` still never rejects but now returns a
  `PersistFailureReport` — `failures` is a sampled view, `total` the full
  count; the ledger itself is uncapped (keyed by path, so bounded by the
  distinct paths written — the same order as the mirror's own index), keeping
  every failure healable so `total` returns to 0 after a quota event. A caller
  that promises durability (the playground install stamp) gates on
  `total === 0` instead of trusting FIFO order across silently-failed ops.

- **Write-through FIFO ordering pinned as a contract (ADR-0187).** `OpfsFsSync`'s
  `enqueuePending` serialization is now load-bearing for the playground's non-blocking install
  stamp ("durable stamp implies durable tree" via queue order, not a blocking flush): a
  RED-on-parallelize test asserts completion order equals call order under inverted per-write
  latencies, and the site carries the contract comment.

### Fixed

- **mkdir missing-parent errors name the TARGET** in `MemoryBackend`,
  `OpfsFsSync` and async `OpfsVfs.mkdir` (was: the missing/failing component —
  the one gap in the "errors name the TARGET path" contract above; review
  2026-07-05 handoff #7).
- **PR #115 review follow-up:** `OpfsVfs.rm(path, { force:true })` now
  suppresses only `ENOENT`; through-file (`ENOTDIR`), permission, quota, and
  browser I/O failures stay loud instead of being reported as success.
  `OpfsFsSync.cpSync('/file/child', dst)` now reports `ENOTDIR` with the
  source path instead of collapsing the traversal failure to `ENOENT`.
  `OpfsFsSync.writeFileSync('/dir', bytes)` now throws `EISDIR` instead of
  mutating the warm index from directory to file and leaving stale descendants.
- **`openReadable` validates its window.** `chunkSize: 0` previously looped the
  pull callback forever (reader hang); a negative `start`/`end` fell into
  `subarray`'s from-the-end semantics. Both are loud `RangeError`s now, in
  `MemoryVfs` and OPFS `chunkedFileStream`.

- **`MemoryBackend.rename` now invalidates cached dirents for both source and
  destination parents.** A move after `readdirSync()` no longer leaves stale
  directory listings in the file manager or sync VFS consumers.
- **`MemoryBackend.writeFile` mtime is now strictly monotonic on overwrite.** Two writes to the same file within one clock tick previously shared the same `Date.now()` mtime; an overwrite now bumps mtime to at least `prev + 1`. Closes a silent-data-loss hole for mtime-trusting stat caches: isomorphic-git's racy-clean index shortcut (`compareStats`) compares mtime only at SECOND granularity but `ino` exactly, so a same-byte-length edit was invisible to `git status`/`diff`. Deterministic guard: `mtime-monotonic.test.ts`. Pairs with the `@riftydev/git` fs-adapter's mtime-derived `ino` (ADR-0167).

### Performance

- **`normalizePath` already-normalized fast-path + internal `dirnameNormalized`/`basenameNormalized` helpers (#10).** An already-normalized ABSOLUTE path now returns from `normalizePath` untouched (no split/stack allocation); relative inputs still take the slow path. Two new INTERNAL helpers (`dirnameNormalized`/`basenameNormalized`) skip the redundant `normalizePath` pass `dirname`/`basename` run, threaded only into provably-normalized call sites (`MemoryBackend.writeFile`/`rm`; `OpfsFsSync` `ensureHandle`/`attachChild`/`detachChild`/`writeFileSync`/`loadFixture`). Byte-identical to the prior `normalizePath`/`dirname`/`basename` across the full edge set (`/a/..`, `/a/.`, `/a//b`, relative, `''`, dotted names, trailing slash) — proven by unit-parity (helper === public fn) + a node-parity case (`cases/path/normalize-fastpath.case.ts`). Helpers stay INTERNAL (NOT exported from `src/index.ts`) so the public `@riftydev/vfs` surface is unchanged; preserves the ADR-0037 normalisation invariant. Behavior-preserving / contract-stable (ADR-0081 rule 5; CHANGELOG-only). Per `docs/perf/js-runtime-perf-audit-2026-06-05.md` + `…-adr-plan-2026-06-06.md` (#10).
- **`OpfsFsSync.writeFileSync` takes ONE shared defensive slice (#3, Q-2026-06-06-319).** The two independent `data.slice()` (content cache + async write-through) collapse to a single shared copy (2N→N copies/write). The retained entry-point slice is the SOLE barrier severing a live mutable caller buffer (and WASI `fd_write`'s in-place reuse, fd.ts:88) from cached content — `readFileBytesSync` returns the cache by reference; the write-through consumer (`OpfsVfs.writeFile`) is read-only, so the two surfaces safely share one copy. Merging is safe; dropping the copy is the regression (OPFS aliasing gate verdict: safe-to-proceed). Pins the invariant with aliasing guards in `opfs-sync.test.ts` (+ a complementary `runtime-wasi/.../fd.test.ts` fd_write reuse guard). Provisional judgment recorded in `OPEN_QUESTIONS.md` (**Q-2026-06-06-319**) with a `// TODO(ADR)` marker at the shared-slice site. Per `docs/perf/js-runtime-perf-audit-2026-06-05.md` + `…-adr-plan-2026-06-06.md` (#3).
- **`readdirSync` caches the sorted dirent list per directory (memory + OPFS backends).** `MemoryBackend.readdirEntries` and `OpfsFsSync.readdirSync` memoise the sorted, kind-resolved dirent array instead of re-sorting + rebuilding per call. The cache invalidates on every create / unlink / rename AND on a child's kind/identity change (e.g. `writeFileSync` over an existing name that flips a dirent's type) — invalidated on every `children.set`/`delete`/`clear` (memory) and on every per-child `index.set` / attach / detach / root-subtree-rm (OPFS), so a stale `dirent.isDirectory()` can never be served. Sort order unchanged (lexicographic — Node parity); returned arrays are frozen. The live async `OpfsVfs.readdir` (real OPFS handle iteration) is deliberately NOT cached (no invalidation channel). Behavior-preserving / contract-stable (ADR-0081 rule 5; CHANGELOG-only). Unit: cache-invalidation tests in `memory.test.ts` + `opfs-sync.test.ts`. Per `docs/perf/js-runtime-perf-audit-2026-06-05.md` + `…-adr-plan-2026-06-06.md`.
### Fixed

- **`OpfsVfs.openReadable` no longer depends on `File.stream()`.** It now serves a
  chunked `ReadableStream` by pulling `File.slice(...).arrayBuffer()` ranges, preserving
  `start`/`end` and `chunkSize` while avoiding the worker/cross-realm stall that forced
  runtime-js `createReadStream` to prefer the sync content cache. The chunking logic is
  extracted to an exported `chunkedFileStream(blob, opts)` helper now covered by unit tests
  (chunk boundaries, half-open `[start, end)` window, end-clamp, empty range) — OPFS itself is
  Node-untestable, but the helper runs head-to-head on a `Blob`. `end` is clamped to the blob
  size (`Math.min`), matching `MemoryVfs`/`SyncMirrorVfs`, so an out-of-range `end` no longer
  enqueues trailing empty chunks. The `Vfs.openReadable` window is documented as half-open
  `[start, end)` (the Node-inclusive `createReadStream` `end` is converted in runtime-js).

- **`OpfsFsSync.flush()` now drains directory-shape persistence, not just file writes/deletes.**
  `mkdirSync` directory creation is tracked in the pending queue, so a flush boundary awaits the
  recursive mkdir persist attempt before reload (best-effort, NOT a durability guarantee — a
  failed persist is still swallowed and reconciles on the next `refreshIndex`, same posture as
  file write-through). `renameSync` also persists moved directory shells, covering
  empty-directory moves that previously only changed the in-memory mirror. Pending OPFS
  side effects are serialized in sync-call order (one global chain — ordering is broader than
  the overlapping-path minimum; revisit if write throughput regresses), and directory rename
  persistence reads uncached indexed files through the paired async surface before removing the
  old subtree. `rmSync('/')` now persists by removing each root child individually — OPFS
  `removeEntry` cannot target the root, so the old single `persistRmAsync('/')` was a silent
  on-disk no-op (PR #21 review fix).
- **`cpSync`/`cpRecursive` copy into the source's own subtree** (`cp -r a a` or `cp -r a a/b`)
  no longer infinite-recurses into a stack overflow — both `MemoryFsSync` and `OpfsFsSync`
  now throw `VfsError('EINVAL')` (the guard `renameSync` already had). Review pass 2026-06-07.

### Added

- **ADR-0083:** `FsSync.statSyncOrNull(path)` — a non-throwing stat returning `null` on a genuine miss (`statSync` stays throwing, Node parity). Implemented in both backends (`MemoryFsSync` via `exists`-gated `stat` over one normalize; `OpfsFsSync` via the warm-index lookup over one normalize). Lets the runtime-js resolver collapse its `existsSync`+`statSync` double-probes to one call. Additive method on the shared `FsSync` interface — precedent ADR-0029/0041. See `packages/runtime-js/CHANGELOG.md` for the consumer-side collapse.
- **ADR-0090:** `FsSync` gains `copyFileSync(src,dst)`, `cpSync(src,dst,{recursive?})`, `renameSync(src,dst)` — `node:fs`-*Sync*-faithful, drawing only on the existing `VfsErrorCode` union (no new codes). `renameSync` **preserves mtime** (memory backend moves the live `Node` ref in O(1); `OpfsFsSync` re-keys `index`/`content`/`times` synchronously and enqueues the async OPFS move via `pending`/`flush`, closing+dropping stale handles). `copyFileSync` stamps dst mtime=now (a copy is a new file). `cpSync` recursive is best-effort fail-fast (Node parity — partial output remains, no rollback). Both backends (`MemoryFsSync`, `OpfsFsSync`) implement all three; adding to the shared `FsSync` interface is an **IRREVERSIBLE** cross-package public-API change — out-of-tree implementors get a `tsc` error until they add the methods. Supersedes the provisional `copyTree`+`rm` rename of Q-2026-06-04-313.
- **ADR-0072:** `OpfsFsSync` content sync I/O is now backed by a synchronous in-memory content cache with async OPFS write-through. `writeFileSync`/`readFileBytesSync` no longer require a pre-opened `FileSystemSyncAccessHandle` and no longer throw `NotImplementedError` (replacing the sync-access-handle hot path of ADR-0013 for file content). `init(paired?)` preloads file bytes from the paired async surface so post-reload reads are synchronous; new `flush()` drains write-through deterministically before a page reload; new `loadFixture()` routes editor saves through `writeFileSync`. `installOpfsFs()` threads the `OpfsVfs` into `OpfsFsSync.init` via a structural `PairedAsyncSurface` type (no reverse import). Public `FsSync` interface unchanged.
- Initial `Vfs` interface (read, write, readdir, mkdir, stat, exists, rm).
- `MemoryVfs` in-memory backend with mkdir-p semantics and recursive deletion.
- Path utilities scoped to VFS (POSIX-style joins/resolves; no Node `path` dependency).
- **ADR-0029:** `FsSync.utimes(path, atimeMs, mtimeMs)` on the interface. `MemoryFsSync` writes through to `MemoryBackend.utimes`; `OpfsFsSync` uses an in-memory atime/mtime side-table (no native `FileSystemSyncAccessHandle` mtime mutation). Throws `VfsError('ENOENT')` for unknown paths.
- **ADR-0041:** `Vfs.utimes(path, atimeMs, mtimeMs): Promise<void>` symmetric with the sync side. `MemoryVfs` delegates to `MemoryBackend.utimes`; `OpfsVfs` keeps its own in-memory side-table (no native mtime mutation through `FileSystemFileHandle`).
- `normalizeAbsolute(p)` path helper — normalises absolute inputs and rejects relative inputs loudly (ADR-0199). Used as the documented entry-point invariant for `Vfs` / `FsSync` implementations.

### Changed

- **Layer hygiene (D-A):** `NotImplementedError` is now defined locally in `errors.ts` instead of imported from `@riftydev/io`. Removed `@riftydev/io` from `dependencies` — vfs is below io in the layer diagram, so the upward edge was a hard-rule violation. Class shape and message format match the io copy verbatim (only identity differs).
- `NotImplementedError` is now re-exported from `@riftydev/vfs` public surface so callers (e.g. the playground sync-mirror adapter) can throw it without reaching for `@riftydev/io` — vfs sits below io in the layer diagram, so this gives downstream layers a layer-correct import path.
- **Normalisation invariant:** `Vfs` and `FsSync` interfaces now document that every public method normalises its `path` argument on entry. `MemoryVfs` and `MemoryFsSync` apply `normalizeAbsolute` at each entry; `MemoryBackend.writeFile`/`rm` switched to `normalizeAbsolute` so relative inputs (`./foo/../bar.txt`) no longer corrupt parent/name slicing. Backends MAY assume normalised input from this interface but should still tolerate external sources.
- `MemoryFsSync.statSync` return type now matches `FsSync.statSync` — `{ isFile, isDirectory, size?, mtime? }` — instead of inferring the wider `MemoryStat` shape with always-present fields. The `MemoryStat` shape is a subtype, so consumers that depended on always-present fields are unaffected at runtime, only the declared surface narrows.
- **ADR-0037 — single sync surface for the runtime.** `FsSync` is now the sole sync VFS contract consumed by the JS module loader and WASI preopens (the runtime-js `SyncVfs` / `MemorySyncVfs` pair is deleted). No source change in this package; documenting the cross-package contract since `MemoryFsSync` + `MemoryBackend` are now the only shared sync backend within a Worker realm — `load-fixture`, `fs.readFileSync`, module resolution, and WASI ops all consult one tree. See `packages/runtime-js/CHANGELOG.md` for the consumer-side change.
- **F6 (2026-05-26 vfs audit) — `MemoryBackend` is private to its wrappers.** `MemoryVfs.backend` and `MemoryFsSync.backend` were `readonly` public fields; they are now held in private slots (`#backend`). The async/sync pairing previously sniffed `instanceof MemoryFsSync` inside `setSyncMirror` to autopair an async view from `impl.backend` — that branch is gone. `setSyncMirror(impl, { async? })` now takes the paired async surface as an explicit option; `installMemoryFs`/`installOpfsFs`/`resetSyncMirror` and the runtime-js worker entry pass it at the call site. Type-level + runtime tests in `memory.test.ts` assert `.backend` no longer exists on the public surface. `createMemoryFs()` remains the canonical factory when both surfaces need to share a backend.
- **ADR-0041 — `FsSync.readdirSync` returns `readonly VfsDirent[]`** (was `readonly string[]`). Symmetric with `Vfs.readdir`. `MemoryFsSync` routes through `MemoryBackend.readdirEntries`; `OpfsFsSync` derives `isFile`/`isDirectory` from each child entry in its in-memory index. Eliminates the N+1 `statSync` per child that the playground sync-mirror adapter and `fs.readdirSync({ withFileTypes })` previously paid. Downstream consumers updated to read `.name` instead of bare strings.

### Fixed

- `MemoryBackend.rm` on a non-empty directory (without `recursive: true`) now raises `VfsError('ENOTEMPTY')` instead of `VfsError('EPERM')` — Node's `fs.rmSync` parity. `VfsErrorCode` gains the `'ENOTEMPTY'` variant. `mapOpfsError` translates browser `InvalidModificationError` to the same code, so OPFS and in-memory backends agree. The WASI `path_remove_directory` workaround that hand-rolled an empty-directory probe is removed (see `packages/runtime-wasi/CHANGELOG.md`).
- `OpfsFsSync` now implements all seven `FsSync` methods. Previously `readdirSync`/`mkdirSync`/`rmSync` threw `NotImplementedError('use OpfsVfs')` — every consumer that asked `syncMirror().mkdirSync` (shell `mkdir`, WASI `path_create_directory`, `fs.ts`) silently broke under the OPFS backend, violating the "backend swap memory↔OPFS without touching callers" promise. Directory-shape ops now read/write an in-memory dir-tree mirror seeded by `walkOpfsTree` at boot; persistence to OPFS is fire-and-forget (mirror is authoritative for sync callers, OPFS catches up best-effort).
