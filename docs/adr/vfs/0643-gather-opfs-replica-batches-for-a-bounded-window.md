# ADR 0643: Gather OPFS replica batches for a bounded window

Status: Accepted
Date: 2026-12

> TL;DR: an idle replica drain admits its next batch 100 ms after the first
> ready op (next turn at 4096 ops or 16 MiB of capture, at once on every
> barrier and at a Workbench command's end); a write without a barrier is
> admitted into a commit at most 100 ms after it is made (on a live event
> loop), or when the commit then running lands if later, and is on OPFS when
> its own commit lands; a page killed before that reopens to the committed
> prefix.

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
deadline gathers.

Nothing documented promises how soon a write without a barrier reaches OPFS:
durability is promised at barriers only — `flush()` / receipts, fsync,
project close, owner shutdown, SDK command results and `release()`
(packages/workbench/README.md §Persistence policy, packages/rifty/README.md
"Eval success never certifies persistence", ADR-0261 "install exit remains
background"). Main's implicit window was "the commit in flight, then one more".

Mechanism sweep (fault-classes §Class-kill): no new correlation, FIFO, epoch,
ledger or lock. The scheduler's ready FIFO, its one-commit-at-a-time
serialization and its watermark barriers already exist; only the admission
trigger changes (the microtask flag becomes a deadline timer). Repo
coalescers (`workbench-owner-runtime.ts` durability-progress frames, stream
microtask flags) schedule events, not persistence: nothing to reuse.

## Decision

1. **Deadline.** Batch mode only (the files layout keeps its lanes). An idle
   drain admits the ready ops `REPLICA_GATHER_MS` = 100 ms after the first of
   them was enqueued; behind a commit in flight an op goes at
   max(its enqueue + 100 ms, that commit's settle). Admission stays a timer
   turn, never inside the caller's mutation. The deadline is a timer of the
   owner's realm: a task that blocks that event loop delays it, as it delays
   every timer (and main's microtask admission). Why 100: simulated on the
   counted traces, 25/50/100/200 ms leave npm 224/124/67/36 and pnpm
   304/174/96/50 commits — 100 ms removes ~91–94 % of commits and keeps the
   segment count of a whole install near the 64-segment compaction trigger;
   doubling it saves ≤ 50 more ~5.5 ms commits per install for twice the loss
   window.
2. **Barriers admit at once.** `reportingBarrier` (`flush`, so every flush
   caller), `settledBarrier` (`fence`, `closeAll`), `afterMutations`
   (`persistMutation`, the paired async surface) and `syncFile` (both) make
   every op enqueued before the call due: admitted now when idle, else the
   moment the commit in flight settles. Each keeps its meaning: it resolves
   when those ops are at the OPFS surface (its own bound unchanged).
3. **Bounds on what waits.** A waiting op holds its paths, never bytes: the
   capture reads the live tree at admission (ADR-0425). What a gather grows is
   the capture of its batch — a copy of each touched file plus the encoded
   segment, ~2× its bytes, transiently. An idle gather is due at
   `REPLICA_GATHER_MAX_OPS` = 4096 ops (19× the largest gather counted,
   218 ops; ~1 MB of op records) or `REPLICA_GATHER_MAX_BYTES` = 16 MiB of
   capture (each path once, at its current size; largest counted 1.94 MB):
   a commit costs ~6 ms + 5.4 ms/MB (measured), so past 16 MiB the fixed
   cost is < 7 % of the commit and cutting there loses nothing measurable,
   admitted at the next timer turn. The caps bound an idle gather only: ops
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
   installs Node's, whichever order it then opens storage in: gather
   deadline and batch watchdog (the files
   layout keeps its lanes' timer source). Guest timers break the drain in
   every replica host: the no-COI owner installs them after opening
   (ADR-0620) — they would hold a guest program open up to 100 ms, and a
   watchdog armed inside a guest invocation died with its scope
   (`clearTimersSince`), parking `flush()` on a wedged commit; a runtime
   Worker with OPFS storage installs them before opening — their dispatch
   drops callbacks once the guest process exits, so a later
   `runtime.writeFile` would gather forever. A guest replacing
   `performance` (fake timers) would move deadlines it did not set. Tests
   supply a clock through the drain's `timers` seam.
6. **A command's end admits.** When a Workbench terminal command ends (PTY
   `beforeExit`, before `pty:exit` reaches the prompt) the owner admits what
   gathered, not waiting for it: the command end stays non-durable
   (ADR-0261): back at the prompt its writes are in the commit in flight or
   queued right behind it, as on main. The no-COI SDK already awaits a flush at the end of a command,
   `runBin` and install. Nothing else: page hide/unload cannot be seen by a
   Worker and a kick there cannot be guaranteed to land; `restart()`/
   `dispose()` keep their behavior (no flush) — the deadline bounds that
   loss.
7. **Who reads the committed store.** The replica's async surface
   (`readFile`, `stat`, `readdir`, `exists`, `openReadable`) reads the
   committed store (ADR-0425 §5), which the window makes lag the live tree.
   Its readers:
   - Workbench owner storage proof: after its own `flush()`;
   - no-COI installer equality (`InstallMirrorVfs`): only a path
     `isPersistenceClean` reports with nothing pending (a gathered op is
     pending);
   - Workbench and no-COI guest realms: none — their async view is
     `SyncMirrorVfs`, the live tree;
   - a runtime Worker given `storage`: the realm's async view, read by a
     guest `fs.createReadStream`; the browser row shows the guest streaming
     its own fresh writes (`runtime-worker-opfs-flush.spec.ts`).

## Consequences

- Durability window, documented: without a barrier a write is admitted into
  a commit at most 100 ms after it is made (a live event loop), or when the
  commit then running lands if later, and is on OPFS when its own commit
  lands (main: admitted when the commit then running lands). A tab, Worker or owner killed before that (tab close,
  reload, crash, SDK `dispose`/`restart` of a still-running resident or
  `runtime.writeFile` writer) reopens without those writes — at the last
  committed prefix, never torn; `restart().unflushedWrites` reports SDK
  operations only, so such a loss is silent (as on main, wider window).
- After a Workbench command (`npm install`) returns to the prompt nothing is
  gathering: its tail is in the commit in flight (and at most one queued
  behind it), on OPFS when they land — as on main.
- Fewer commits and base compactions per install (PR counts); fsync and
  flush cost one commit of what gathered since the last admission, plus the
  one in flight.
- Proof: `opfs-replica-gather.fault.test.ts` (supplied clock: deadline at
  exactly 100 ms, both caps, a 48 MiB idle burst, a held commit past both
  caps, kill at every point → exact committed prefix; real clock: a 1 s
  stream across windows with 20 ms commits — commit count and per-write
  lag —, admission behind a commit, both caps, the byte de-duplication at
  a path's last size, a barrier's watermark, the batch behind a commit
  whole, every barrier, the realm's clock in either install order and
  under a guest `performance`);
  `workbench-project-runtime.test.ts` (a writing command's `pty:exit` finds
  its write in a commit, which the command end does not wait for);
  `tests/browser-unit/replica-gather-reload.spec.ts` (real OPFS: reload mid
  burst after fsync, mid write stream after a flush, after a flushed install,
  mid `npm ci`; no browser row at the prompt — an immediate reload may
  legitimately lose the commit in flight, so only a timing threshold could
  tell admission at the prompt from 100 ms later);
  `tests/browser-unit/runtime-worker-opfs-flush.spec.ts` (a runtime Worker
  guest streams the bytes it just wrote, §7).
