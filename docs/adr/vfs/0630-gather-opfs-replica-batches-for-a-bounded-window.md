# ADR 0630: Gather OPFS replica batches for a bounded window

Status: Accepted
Date: 2026-12

> TL;DR: an idle replica drain admits its next batch 100 ms after the first
> ready op (at once at 4096 ops or 16 MiB of capture, at once on every
> barrier); a write without a barrier reaches OPFS at most 100 ms later than
> before, and a page killed inside that window reopens to the committed prefix.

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
| `pnpm add express` | 3 462 | 1 097–1 144 | 2 | 17–18 | 430–460 MB |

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
   turn, never inside the caller's mutation. Why 100: simulated on the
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
   segment, ~2× its bytes, transiently. A gather is due at
   `REPLICA_GATHER_MAX_OPS` = 4096 ops (19× the largest gather counted,
   218 ops; ~1 MB of op records) or `REPLICA_GATHER_MAX_BYTES` = 16 MiB of
   capture (each path once, at its current size; largest counted 1.94 MB):
   a commit costs ~6 ms + 5.4 ms/MB (measured), so past 16 MiB the fixed
   cost is < 7 % of the commit and cutting there loses nothing measurable. Ops that arrive in the same task or while a
   commit runs join the batch, exactly as on main.
4. **Format and consistency unchanged.** Same `.rifty-replica-v1` segments and
   HEAD. A batch is still every ready op and its capture is the live tree
   after exactly those ops, so HEAD is always the state after a prefix of the
   op sequence; a kill while gathering, inside a commit or between commits
   reopens to the last closed HEAD.
5. **The gather timer is the realm's own**, captured when the drain opens.
   The no-COI owner's realm gets Node's keepalive-counting timers after ready
   (ADR-0620); a gather timer armed there would hold a guest program open up
   to 100 ms after its last write. The report watchdog keeps its timer source.
6. **No other flush events.** A Workbench command's end stays non-durable
   (ADR-0261); SDK command results already flush. Page hide/unload: a Worker
   cannot see it and a kick there cannot be guaranteed to land; the deadline
   bounds the loss instead.

## Consequences

- Durability window, documented: without a barrier a write reaches OPFS at
  most 100 ms after it was made, plus the commits running then (main: those
  commits only). A tab, Worker or owner killed inside it (tab close, reload,
  crash, SDK `dispose`/`restart` of a resident or `runtime.writeFile` writer)
  reopens without those writes — at the last committed prefix, never torn.
  After `npm install` returns to the prompt the tail reaches OPFS within
  100 ms plus the commits then running.
- Fewer commits and base compactions per install (PR counts); fsync and
  flush cost one commit of what gathered since the last admission, plus the
  one in flight.
- Proof: `opfs-replica-gather.fault.test.ts` (deadline at exactly 100 ms,
  each barrier, both caps, a 48 MiB burst, kill at every point → exact
  committed prefix); `tests/browser-unit/replica-gather-reload.spec.ts`
  (real OPFS: reload mid burst after fsync, after flush, mid `npm ci`).
