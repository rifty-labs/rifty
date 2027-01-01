# ADR 0643: Space OPFS replica batch admissions 100 ms apart

Status: Accepted
Date: 2026-12

> TL;DR: an idle replica drain admits as on main (a microtask), unless a
> batch was admitted less than 100 ms ago — then 100 ms after that admission
> (at once at 4096 ops or 16 MiB of capture, on every barrier and at a
> Workbench command's end). A write that follows an admission by less than
> 100 ms waits for the spacing: it is admitted when 100 ms have passed since
> that admission, on the owner realm's timer (a busy event loop delays it), or
> when the commit then running lands if later, and
> is on OPFS when its own commit lands; a page killed before that reopens to
> the committed prefix. A write after a quiet 100 ms goes as on main.

## Context

Replica mode (ADR-0425) has one batch executor: one commit = one immutable
segment + one HEAD swap, ~5.5 ms however small. The scheduler admitted a batch
a microtask after the drain went idle, so an install became a train of tiny
commits, and every 64 segments forced a base compaction that rewrites the
whole tree (~150–300 ms, tens of MB). Counted on main a1e64d6b8, persisted
Workbench (scratch instrument in the owner, 2 runs each; numbers in the PR):

| command | ops | commits | ops/commit (median) | base | segment bytes |
|---|---:|---:|---:|---:|---:|
| `npm install express` | 3 218 | 731–737 | 3–4 | 12 | 200 MB |
| `pnpm add express` | 3 462–3 494 | 1 016–1 144 | 2 | 15–18 | 386–460 MB |

Ops arrive as one long burst (npm: 9.2 s, median gap 1.2 ms, p99 24 ms; pnpm:
11.7 s, p99 41 ms), so "wait until quiet" never fires mid-install; only a
clock gathers. A delay before every batch (100 ms after its first op) also
took a lone save's immediacy; spacing admissions keeps it. Neither keeps a
first open's partial durability progress (one N/N step where main reports
two; Consequences).

Nothing documented promises how soon a write without a barrier reaches OPFS:
durability is promised at barriers only — `flush()` / receipts, fsync,
project close, owner shutdown, SDK command results and `release()`
(packages/workbench/README.md §Persistence policy, packages/rifty/README.md
"Eval success never certifies persistence", ADR-0261 "install exit remains
background"). Main's implicit window was "the commit in flight, then one more".

Mechanism sweep (fault-classes §Class-kill): no new correlation, FIFO, epoch,
ledger or lock. The scheduler's ready FIFO, its one-commit-at-a-time
serialization and its watermark barriers already exist; only the admission
trigger changes (main's microtask flag, plus one timer while the spacing runs). Repo
coalescers (`workbench-owner-runtime.ts` durability-progress frames, stream
microtask flags) schedule events, not persistence: nothing to reuse.

## Decision

1. **Spacing.** Batch mode only (the files layout keeps its lanes). An idle
   drain admits the ready ops on main's microtask (never inside the caller's
   mutation), unless a batch was admitted less than `REPLICA_GATHER_MS` =
   100 ms ago: then when 100 ms have passed since that admission (a timer).
   Behind a commit in flight the next batch goes at max(the last admission +
   100 ms, that commit's settle). So a write after a quiet 100 ms goes as on
   main, and a burst makes at most one batch per 100 ms plus its first. The leading
   admission is main's microtask, not a 0 ms timer: a timer turn would come
   after the writer's promise chain and gather it into one batch again. The
   timer is the owner realm's: a task that blocks that event loop delays it,
   as it delays every timer (and main's microtask); one that fires early (a
   truncated delay, a coarse loop clock) waits out the rest, so two admissions
   are never closer than 100 ms. Why 100: on the counted
   traces a 100 ms clock removes ~91–94 % of commits (simulated for a delay
   of 25/50/100/200 ms: npm 224/124/67/36, pnpm 304/174/96/50 commits; a
   burst is spaced the same way, one batch per 100 ms) and keeps a whole
   install's segments near the 64-segment compaction trigger; doubling saves
   ≤ 50 more ~5.5 ms commits per install for twice the loss window.
2. **Barriers admit at once.** `reportingBarrier` (`flush`, so every flush
   caller), `settledBarrier` (`fence`, `closeAll`), `afterMutations`
   (`persistMutation`, the paired async surface) and `syncFile` (both) make
   every op enqueued before the call due: admitted now when idle, else the
   moment the commit in flight settles. Each keeps its meaning: it resolves
   when those ops are at the OPFS surface (its own bound unchanged).
3. **Bounds on what waits.** A waiting op holds its paths, never bytes: the
   capture reads the live tree at admission (ADR-0425). What a gather grows is
   the capture of its batch — a copy of each touched file plus the encoded
   segment, ~2× its bytes, transiently. Ready ops waiting out the spacing are due at
   `REPLICA_GATHER_MAX_OPS` = 4096 ops (19× the largest gather counted,
   218 ops; ~1 MB of op records) or `REPLICA_GATHER_MAX_BYTES` = 16 MiB of
   capture (each path once, at its current size — a path a rename or a
   recursive rm moved away counts 0; largest counted 1.94 MB):
   a commit costs ~6 ms + 5.4 ms/MB (measured), so past 16 MiB the fixed
   cost is < 7 % of the commit and cutting there loses nothing measurable,
   admitted on the next microtask. The caps bound a spaced gather only: ops
   that arrive in one task, or while a commit runs, join the next batch whole,
   exactly as on main — a batch is never split, because its capture is the
   live tree (a part would carry later ops' bytes: no prefix). That batch
   grows without bound only if writes outpace commits (~185 MB/s at
   5.4 ms/MB); a hard bound needs writer back-pressure (backlog
   `vfs/replica-writer-back-pressure`).
4. **Format and consistency unchanged.** Same `.rifty-replica-v1` segments and
   HEAD. A batch is still every ready op and its capture is the live tree
   after exactly those ops, so HEAD is always the state after a prefix of the
   op sequence; a kill while gathering, inside a commit or between commits
   reopens to the last closed HEAD. A commit that fails (quota, I/O) is
   reported by the failure ledger and not retried (ADR-0425, unchanged): a
   later commit can land without it, so after a reported failure HEAD is not a
   prefix — the dirty `flush()` report is the signal.
5. **The replica drain's clock is the realm's own** (timers and
   `performance.now`), taken when the vfs module loads — before any runtime
   installs Node's, whichever order it then opens storage in: spacing
   timer and batch watchdog (the files
   layout keeps its lanes' timer source). Guest timers break the drain in
   every replica host: the no-COI owner installs them after opening
   (ADR-0620) — they would hold a guest program open up to 100 ms, and a
   watchdog armed inside a guest invocation died with its scope
   (`clearTimersSince`), parking `flush()` on a wedged commit; a runtime
   Worker with OPFS storage installs them before opening — their dispatch
   drops callbacks once the guest process exits, so a later
   `runtime.writeFile` would wait forever. A guest replacing
   `performance` (fake timers) would move admissions it did not set. Tests
   supply a clock through the drain's `timers` seam.
   Correction 2026-12-25: so the drain holds no guest loop, and a program
   waiting for `fsync` on it ended at 0 in the middle of the wait (the guest
   watchdog had held it by accident). The wait itself holds the loop of the
   process that asked, in `fs` (`stillInFlight`, `fs-io-turn.ts`).
6. **A command's end admits.** When a Workbench terminal command ends (PTY
   `beforeExit`, before `pty:exit` reaches the prompt) the owner admits what
   gathered, not waiting for it: the command end stays non-durable
   (ADR-0261): back at the prompt its writes are in the commit in flight or
   queued right behind it, as on main. The no-COI SDK already awaits a flush at the end of a command,
   `runBin` and install. Nothing else: page hide/unload cannot be seen by a
   Worker and a kick there cannot be guaranteed to land; SDK `restart()`
   flushes, bounded, before replacing the Worker (#1399); `stopResident()`/
   `dispose()` keep their behavior (no flush) — the spacing bounds that loss
   (backlog `restart-loses-unbarriered-opfs-guest-writes`).
7. **A replica read sees the writes before it that change its answer.** The
   replica's async surface (`readFile`, `stat`, `readdir`; `exists`,
   `readFileText`, `openReadable` through them) reads the committed store
   (ADR-0425 §5), which the spacing makes lag the live tree by up to 100 ms
   plus a commit. Reader that sees it: an embedder's `asyncVfs()` after
   `initBackend({ namespace })`, which a `Shell` without `fileSystem` runs
   `git` through: `git init` writes `.git` through the sync mirror and `git add`
   looks for it through this view — `not a git repository`, every run, on main
   too (a commit in flight is already wider than that gap). Rule: before its store
   call a read runs `flush()`'s bounded barrier (`reportingBarrier`: never
   rejects; a wedged commit releases it at the report timeout — behind a commit
   in flight, after that commit too, as `flush()`; a failed one leaves the read
   as on main) when an op is pending
   - at the read's path or an ancestor — a write, a parent's `rm -r`, a rename
     whose source or destination is the path or an ancestor;
   - for `readdir`, directly inside the path — a create, remove or rename end
     there changes the listing; a grandchild does not, so the rule stops at
     direct children. For `stat` such an op changes only the directory's
     mtime (a replica directory's size is always 0, its mode is its own op),
     which its commit takes from the live tree: with nothing pending at or
     above the path, `stat` answers kind, size and mode from the store and,
     when an op was pending directly inside at the call, the mtime the live
     tree had then — taken before the store read, which that child's commit
     may outrun. It waits for no child (`exists` through it). That child's
     commit failing (§4, a dirty `flush()`) leaves the store's older mtime
     until a later commit under the directory heals it. With an op pending at
     or above, the store answers after the barrier.
   A link is followed by a second store call on its target path
   (`LinkResolvingVfs`), with its own check: a pending op on the target or on a
   directory of its resolved path is seen. A barrier's commit captures the live
   tree (§3), so the read may also see writes made after it, never miss one
   made before. Nothing pending → no barrier, and the store read starts in the
   call's turn, as on main. Cost:
   a lookup per path prefix in the scheduler's registry and per-directory
   child index (`/`'s children: a registry walk, stopping at the first; the
   registry is unbounded behind a commit, §3); a barrier costs
   one commit of what gathered. Readers:
   - embedders (above);
   - Workbench owner storage proof: after its own `flush()`;
   - no-COI installer equality (`InstallMirrorVfs`, as on main): only on a
     path `isPersistenceClean` reports with nothing pending at or above it —
     `readFile` for a write, `stat().isDirectory` for `mkdir -p`. A pending
     direct child leaves a directory clean: every install's stamp demote
     removes `node_modules/.rifty-install-stamp.json`, each bin claim's
     `mkdir -p .bin` follows the last shim's write. So neither read waits,
     and a cached install's `mkdir -p` enqueues no op (one would put a pending
     op above every path under it and turn their skips into writes). Counted
     (no-COI `vite@7.3.6`, 4 bins, cold + 2 repeat installs, 2 runs; ops /
     commits / reads waited): this rule 344/4/0, 19/7/0, 19/7/0; main at the
     same base the same. Before (other bases): a pending direct child making
     a directory unclean added a directory op per claim (23 ops per repeat),
     and with it the cached install's writes; a `stat` waiting for children
     gave 5/10/10 commits, 3 reads waited per repeat;
   - Workbench and no-COI guest realms: none — kernel workers pair no async
     view (`sync-rpc-fs.ts`), the no-COI one is `SyncMirrorVfs`, the live tree;
   - a runtime Worker given `storage`: none on the guest stream path — guest
     `fs.createReadStream` is Node's own `internal/fs/streams` ReadStream
     (`installRootStreams`, runtime-js `process-streams.ts`), reading by fd
     through the live sync mirror; `ReplicaVfs.openReadable` is not reached
     (traced). Guard row: `runtime-worker-opfs-flush.spec.ts`.

## Consequences

- Durability window, documented: without a barrier a write that follows an
  admission by less than 100 ms is admitted when 100 ms have passed since that
  admission, on the owner realm's timer (a busy event loop delays it, §1), or
  when the commit then running lands if later, and is
  on OPFS when its own commit lands; any other write is admitted as on main
  (when the commit then running lands). A tab, Worker or owner killed before that (tab close,
  reload, crash, SDK `dispose`/`stopResident` of a still-running resident or
  `runtime.writeFile` writer) reopens without those writes — at the last
  committed prefix, never torn; such a loss is silent (as on main, wider
  window). SDK `restart()` waits for them within its bounds and reports
  `unflushedWrites: true` past them (#1399).
  Under an install's `hold()` neither the spacing nor the caps admit a batch:
  only a barrier or the end of the hold does (ADR-0309).
- After a Workbench command (`npm install`) returns to the prompt nothing is
  waiting out the spacing: its tail is in the commit in flight (and at most
  one queued behind it), on OPFS when they land — as on main.
- Flush progress (ADR-0359) is one step per batch settle: a flush whose
  pending ops fit one batch, with no commit in flight, reports one terminal
  step. A first open's progress flush is its 4 acquisition ops: main admits
  the first alone (`[1/4, 4/4]`); the spacing holds it when it follows the
  open's earlier admissions by < 100 ms, and the barrier admits all 4
  (`[4/4]`, 8 of 9 runs). The public first open of the ms snapshot drains
  three flushes: `[1/1] [9/9] [1/1]`, main `[1/1] [7/9, 9/9] [1/1]`.
  Decided (user, 2026-12-25): a mid-drain step is required only when the
  drain spans more than one batch settle. ADR-0359's decisions stand (real
  counts, monotone, terminal `persisted === total`); they never required a
  partial step, so it carries no correction. Rows:
  `first-open-progress.spec.ts` (owner ipc) and
  `public-project-open-progress.spec.ts` (public health, ms snapshot) guard
  bounds, every drain ending terminal, nothing after the open resolves, and
  settlement clearing it. The mid-drain step: the same public row over a
  48 MiB snapshot payload, whose batch commits while the open's next writes
  gather (`[20/22, 22/22]`), and `replica-flush-progress.spec.ts` (owner
  port, a burst past the cap).
- Fewer commits and base compactions per install (PR counts); fsync and
  flush cost one commit of what gathered since the last admission, plus the
  one in flight.
- Proof: `opfs-replica-gather.fault.test.ts` (supplied clock: a write after
  quiet admitted on the microtask, one inside the spacing at exactly 100 ms
  after the admission, both caps, a 48 MiB burst, a held commit past both
  caps, kill at every point → exact committed prefix; real clock: a 1 s
  stream with 20 ms commits — commits per 100 ms and per-write lag —, admission behind a commit, both caps, the byte de-duplication at
  a path's last size, a barrier's watermark, the batch behind a commit
  whole, every barrier, the realm's clock in either install order and
  under a guest `performance`);
  `workbench-project-runtime.test.ts` (a writing command's `pty:exit` finds
  its write in a commit, which the command end does not wait for);
  `replica-flush-progress.spec.ts` (real OPFS: a burst reaching the byte cap
  inside the spacing, its tail and a `flush({ onProgress })` → steps
  65/81, 81/81);
  `tests/browser-unit/replica-gather-reload.spec.ts` (real OPFS: reload mid
  burst after fsync, mid write stream after a flush, after a flushed install,
  mid `npm ci`; no browser row at the prompt — an immediate reload may
  legitimately lose the commit in flight, so only a timing threshold could
  tell admission at the prompt from 100 ms later);
  `tests/browser-unit/runtime-worker-opfs-flush.spec.ts` (a runtime Worker
  guest streams the bytes it just wrote, §7);
  `tests/browser-unit/replica-async-read.spec.ts` (an embedder's composition,
  real OPFS, each read right after its write inside the spacing: `git add`
  after `echo`, readFile/stat/readdir/exists, both rename ends, a directory's
  mtime, a child after its parent's `rm -r`, a read through a link);
  `opfs-replica-gather.fault.test.ts` §replica reads (each case of §7's rule
  admits, a grandchild op and nothing pending admit nothing, a wedged commit
  releases a read at the report timeout, a failed one leaves it as on main,
  the installer's clean check: a child leaves a directory clean, an op at or
  above makes it unclean); `replica-async-read.spec.ts` also runs a bin claim
  over the replica: `mkdir -p .bin` right after the last shim, behind a held
  commit, neither waits nor leaves the directory unclean;
  `replica-async-read.spec.ts` `dirMtimeAcrossCommit`: the child's commit lands
  while the directory's store read is out, `stat` still answers its mtime;
  `beforeClose`: reads started before `closeAll()` in the same turn complete;
  `install-mirror-proof.spec.ts` (files layout) `kind`: another writer
  replaced a clean directory with a file, `mkdir -p` does not skip;
  `tests/no-coi/no-coi-install-dedup.spec.ts` (a cached install writes neither
  `nanoid/` nor its `index.js`).

## Corrections (active)

- 2026-12-26 — §2 «`syncFile` (both)» and Consequences «fsync and flush cost one commit of what gathered»:
  overturned for `syncFile` by ADR-0682. A sync request is no barrier: the ops before it go at the
  spacing (a `hold()` notwithstanding), nothing sooner; an earlier failed save is `EIO` at the call.
  `flush`, `fence`, `closeAll` and `persistMutation` keep §2.
- 2026-12-26 — §6 «`stopResident()`/`dispose()` keep their behavior (no flush)» and Consequences
  «SDK `dispose`/`stopResident` … reopens without those writes»: `stopResident()` now flushes
  before replacing, with `restart()`'s bounds (ADR-0377 correction 2026-12-26); `dispose()` keeps §6.
- 2026-12-27 — same §6 and Consequences, for `dispose()`: it flushes too, with the same bounds, before
  letting the Worker go (ADR-0377 correction 2026-12-27); past those bounds, on a failed write, a busy
  owned op or a crash it reopens without them, reported `unflushedWrites`; a closed page, unreported.
- 2027-01-01 — Proof «`beforeClose`: reads started before `closeAll()` in the same turn complete»:
  the row proves only a read by a direct path with nothing pending. Behind a §7 barrier, and through a
  link even with nothing pending, the read rejects `EPERM` `OPFS replica is closed`: backlog
  `vfs/replica-close-rejects-reads-behind-a-pending-op`.
