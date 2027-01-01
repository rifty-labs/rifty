# ADR 0682: A sync request joins the replica's spaced batch

Status: Accepted
Date: 2026-12

> TL;DR: on the OPFS replica layout `fsync`/`fdatasync` (every route:
> fd, `FileHandle`, SQLite xSync and journal delete) answers in the call and
> forces no commit: the ops before it go in the next spaced batch (ADR-0643),
> an install `hold()` notwithstanding. A tab killed before that batch lands
> reopens to an earlier state in order, never torn. After a failed save the
> async forms wait for the drain, `EIO` for the file or a directory above it;
> the owner realm's `fsyncSync` answers in the call (`EIO` for that file, a
> directory above it or `/`). The
> `files` layout stays strict. Volume policy, no knob, nothing per package.

## Context

User decision (2026-12-26): answer a program's "save to disk now" at once,
persist in a batch every 0.1 s; a general filesystem mechanism, not pnpm's,
its design taken from real filesystems.

Every guest durability request reaches one function,
`OpfsFsSync.syncFile`, which was a barrier (`fence` + `flush`: commit now).
Counted, persisted Workbench, static-min, main 1d68cb235 + counters
(ms under load, load1 16–18):

| command | sqlite xSync | sqlite journal delete | fd fsync | guest wait | commits |
|---|---:|---:|---:|---:|---:|
| `pnpm add express` | 134 | 67 | 5 | 3 583 ms | 250 |
| create-vite + `pnpm install` | 34 | 17 | 4 | 1 049 ms | 93 |
| `npm install express` | 0 | 0 | 0 | — | 77 |

pnpm's store index (`node:sqlite`, rollback journal) syncs per transaction;
each forced a ~5.5 ms commit and blocked the guest until it landed. With this
decision: `pnpm add` 55 commits, guest wait 0.

Precedents (read at the source):
- ZFS `sync=disabled` (zfsprops(7)): "disables synchronous requests. File
  system transactions are only committed to stable storage periodically …
  This option will give the highest performance. However, it is very
  dangerous as ZFS would be ignoring the synchronous transaction demands of
  applications such as databases or NFS." Its commit is a txg + uberblock,
  scheduled every `zfs_txg_timeout` (5 s by default; a timeout, not a bound).
- ext4 `commit=5` (max age of the running transaction), `data=ordered`
  (data before its metadata) vs `data=writeback` (no order: "incorrect data …
  in files written shortly before the crash").
- mount(8) `async` is the default; tmpfs `fsync` is `noop_fsync`.
- macOS fsync(2): the drive "may re-order the data so that later writes may
  be present, while earlier writes are not"; libuv (Node 24) tries
  `F_FULLFSYNC`, SQLite does only with `PRAGMA fullfsync` (default off).
- fsync(2) ERRORS: an `EIO` may come from data written through another fd of
  the file; write-back errors reach a later fsync (Linux ≥ 4.13).
- SQLite atomiccommit: the journal's delete "is the instant where the
  transaction commits"; xSync is an order point between journal and database.

Why ZFS calls it dangerous and why it is acceptable here: ZFS's danger is the
window (5 s) against an application that was promised its transaction is on
the platter — it loses acknowledged transactions, while ZFS's copy-on-write
txg still keeps the pool consistent. rifty's replica has the same shape and a
nominally 50× shorter window: a commit is one immutable segment + one atomic HEAD
replace, one commit at a time, a batch's capture the live tree after exactly
its ops (ADR-0425, ADR-0643 §4). So what survives a kill is always the state
after a prefix of every owner operation, across files, renames and unlinks (a
child's write over 256 KiB crosses as several, ADR-0576 §2). A guest
database loses its last transactions, never its consistency: before an xSync
is stored, nothing after it is (a hot journal rolls back, or the commit is
whole). Not ext4 `nobarrier` / `data=writeback` (order lost), not macOS plain
`fsync` (drive reorders): order is never traded. A store without the prefix
property — the `files` layout's parallel per-path lanes — keeps fsync strict.

## Decision

1. **One policy point**: `OpfsFsSync.syncFile`, replica layout, a store
   with nothing unsaved (an empty failure ledger): `scheduler.requestSync()`,
   then `undefined` — ADR-0576's "the store's answer is now". So a guest over
   the sync RPC gets an immediate reply and the owner realm's
   `fsyncSync`/`fdatasyncSync` answer (they threw `NotImplementedError` on a
   promise). While the ledger holds a failure, main's wait (`fence` + `flush`
   at the call, `EIO` when the report holds the path, an ancestor or `/`): a
   program goes past a refused save only up to its next fsync, and a rewrite
   that heals the failure answers success once it lands. The owner realm's
   `fsyncSync`/`fdatasyncSync` cannot wait (its drain runs on its own
   thread): it takes the answer in the call — `requestSync()` first, so a
   rewrite healing the failure goes at the spacing, a hold notwithstanding;
   then `EIO` when the ledger holds the file, a directory above it or `/`,
   else success. It gives up against the wait: the program is not held at its next fsync, and
   an fsync after a healing rewrite is `EIO` until that batch lands. Its async
   `fs.fsync`/`FileHandle.sync` keep the wait. `files` layout:
   unchanged (the wait). Memory, layered, isolate: `undefined`, as before
   (tmpfs).
2. **`requestSync()`** sets a watermark `syncThrough` = the latest op's
   sequence; under a `hold()` (ADR-0309) `gatherWait` holds only ops past it,
   and an idle drain arms the spacing timer. It makes nothing due sooner: the
   ops before the request go at ADR-0643's spacing, held or not. Without the
   lift a sync request inside an install's held placing (40 000 files)
   would wait for the whole placing. What the lifted batch commits is the
   live tree, partial tree included — as the barrier did (#1535); a request
   made just before a `hold()` lifts it for what is placed until that batch
   (a batch is every ready op), where the barrier committed before the hold.
3. **Bound.** The ops before a sync request are admitted one batch interval
   after the previous admission (`REPLICA_GATHER_MS` = 100 ms, on the owner
   realm's timer: a busy loop, a throttled background tab or a frozen one
   delays it), plus the commits it queues behind,
   and are on OPFS when their own commit lands (~6 ms + 5.4 ms/MB). Behind a
   ~330 ms commit (a 48 MiB batch, the `public-project-open-progress` row)
   the interval is that commit: admitted when it lands, ≤ ~330 ms after the
   request, on OPFS one own commit later (≤ ~0.66 s if as large).
4. **Errors.** A batch's failure enters the ledger (ADR-0425): an fsync
   then waits (§1; the owner realm's `fsyncSync` answers in the call instead)
   and is `EIO` for that file, a file under a failed directory or the directory a
   failed path is in (its entry and time went with it), and the `flush()`
   report — so the no-COI command-end flush and Workbench receipts — is dirty. `close` reports nothing, as Linux local
   filesystems. The fsync that was answered before the failure stays answered
   (as Linux: the error goes to the next one). The program went on past it,
   and a later batch alone (a journal's delete) would land without the lost
   writes: so a failed batch holding an op a sync request covered, or failing
   while one is carried, marks its ledger entries carried, and each next batch
   captures the marked paths again with its own, through the same capture
   (a path under a root it deletes gives nothing; its header lists the
   collapsed set) — the live tree of what was lost — until one lands; the
   landing heals them with the ledger's own heal. Bound: the distinct paths
   the ledger holds, as before. A refusing disk is asked less often: after
   `k` commits refused in a row the next spaced batch waits min(100 · 2^`k`,
   3200) ms from the last (`REPLICA_REFUSED_MAX_MS`, under ZFS's 5 s txg
   timeout: never asked less often than a real filesystem commits), the
   gather caps notwithstanding; a landing resets it; barriers go at once.
5. **Still barriers, unchanged**: `flush()` and receipts, `fence()` (install
   stamp), `closeAll`/project close/Save, owner shutdown, SDK `restart()`'s
   bounded flush (#1399), the no-COI command/`runBin`/install-end flush,
   `persistMutation`, the Workbench command end's admission (ADR-0643 §6). A
   program needing per-transaction durability across a tab kill asks the
   embedder for `flush()` (the `sync(1)` analogue).
6. **No knob** (§Simplicity): no scenario needs one today; an embedder whose
   primary data is a guest database on OPFS has `flush()`. One appears →
   a storage option with the scenario attached.

Mechanism sweep (fault-classes §Class-kill): no new correlation, FIFO, epoch,
ledger or lock — `syncThrough` is a threshold of `dueThrough`'s kind in the
one admission function; the carry of §4 is a mark on the ledger's own entries
(the one description of what is unsaved), healed as they are; the refusal
spacing is a second threshold in the same function. (An earlier carried op
list beside the ledger repeated a path per op, never collapsed under a removed
root and grew while the disk refused: three review rounds of one class.)

## Consequences

- Loss, per exit:
  - tab crash, kill, reload, navigation (no pagehide flush, ADR-0643 §6):
    the fsync'd writes of the window (§3) may be missing, at an earlier
    prefix, never torn. Before: nothing after a returned fsync was lost;
  - SDK `stopResident()`/`dispose()` (no flush, unchanged): an fsync'd write
    inside the window is lost without a report (backlog
    `restart-loses-unbarriered-opfs-guest-writes`);
  - `restart()`, project close, Save, owner shutdown: flushed, unchanged.
- After a failed commit of ops no sync request covered, no prefix (ADR-0643 §4,
  unchanged): a later commit can land without it; reported by `EIO` and the
  dirty flush. Covered ops: carried by the next batch (§4). Backlog
  `vfs/replica-commit-after-failed-commit` (the `errors=remount-ro` analogue;
  also: a barrier with no new op does not retry the carried paths, and an
  observed flush that recovers ends below `persisted === total`).
- WASI `fd_sync`/`fd_datasync` stay `E_SUCCESS` without asking the store
  (no `EIO` report): backlog `runtime-js/fs-write-file-flush-ignored`.
- Fewer commits: `pnpm add express` 250 → 55, create-vite + pnpm 93 → 65;
  loaded wall-time in-pair: `pnpm add express` 3/3 faster (PR body).
- Proof: `opfs-sync-fsync.fault.test.ts` (supplied clock: answer in the call,
  admission exactly 100 ms after the last, kill before the land → absent,
  under a hold the batch is the tree so far and the hold resumes, while a
  failure stands a request waits and is `EIO` for the file and a failed
  directory, the next batch carries the failed paths and its landing heals
  them, a failed tree removed is one delete and one header path, a directory
  removed and made again is deleted before its image, the refusal spacing
  exactly 200…3200 ms and reset; real clock: the same properties, two
  refusals in a row, a rewrite under a hold after a failure, the doubling to
  3200 ms; a caller that cannot wait is `EIO` in the call for a failed path,
  answered for another, and under a hold its healing rewrite goes at the
  spacing; a carry ends with the landing that saves what was lost);
  `opfs-persist-ledger.test.ts` (a heal ends a carry, a later timeout of the
  path keeps none; a landing's deleted roots heal in one pass);
  `opfs-replica-carry.fault.test.ts` (a model over the real store: random
  writes, mkdir, rm -r and made again, rename, sync requests, holds and
  barriers on a small or large base while the disk refuses commit k, two in a
  row, by size, then gives room — each landed HEAD, in order, reopens to the
  live tree at one capture, a hold notwithstanding; an append records each
  touched path once, each covered by its header, which lists its deletes and
  no path under a root it deletes; a request is answered in the call iff
  nothing is unsaved; at least the spacing after refusals;
  a seed replays whatever the host's speed); `no-coi-persistence.fault.spec.ts`
  (no-COI owner, a refused save: `fsyncSync` `EIO` for that file, another
  file synced, `fs.fsync` waits and is `EIO`);
  `sqlite-replica-crash.fault.test.ts` (real `node:sqlite` over the real
  replica store, cut at every changing op: `integrity_check` ok, rows whole
  transactions); `sqlite-replica-refused-batch.fault.test.ts` (the guest in
  its own thread over the SAB ring, each op's batch refused in turn after the
  program went past its syncs, once or with the next commit too: the last
  HEAD holds the old or the new
  transaction); `tests/browser-unit/sqlite-cut.spec.ts` (real Chromium
  OPFS, a tab cut with no owner barrier once a segment HEAD lists holds row 60:
  integrity ok, a gapless prefix ≥ 60); `replica-gather-reload.spec.ts`,
  `beside-install-cut.spec.ts` (the fsync'd write lands beside a held
  placing, before its end; the partial tree with it).

## Corrections (active)

- 2026-12-26 — Consequences «SDK `stopResident()`/`dispose()` (no flush, unchanged)»: `stopResident()`
  now flushes the window's fsync'd writes, with `restart()`'s bounds (ADR-0377 correction
  2026-12-26); `dispose()` unchanged.
- 2026-12-27 — same Consequences, for `dispose()`: it flushes them too, with the same bounds (ADR-0377
  correction 2026-12-27).

2026-12-31 — #2218: under a hold, a sync request of ops already past the spacing may have them admitted on the drain's microtask, not a 0 ms timer (§2); the spacing is unchanged.
