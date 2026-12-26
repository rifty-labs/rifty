# ADR 0667: An owner write whose every stage answers synchronously is answered in its turn

Status: Proposed
Date: 2026-12

> TL;DR: a write whose every stage answers synchronously is applied and answered in the turn it
> arrived; a stage with anything ahead keeps today's queued path, in today's order.

## Context

Every guest file write is a sync-RPC to the owner. On its way it passes three async stages: child
guard; project VFS admission → package FIFO → journal scope; Playground `recordMutation` queue.
Even with every queue empty, each stage awaited, so an idle write took 19 microtask turns on
`cc0835df95` before its reply (≈13 of them in the stages). Installs write thousands of files.

## Decision

- One composition, `workers/maybe-sync.ts`: `MaybeSync<T> = T | Promise<T>`; `chain`, `always`,
  `loop`, `onLater`, `later`. A stage's `*Now` entry answers a value when nothing it waits for is
  pending, or a Promise otherwise. Each queue answers for itself: the package FIFO (drain runs
  in the turn that finds an entry, ends in the turn that finds none), the project VFS admission
  gate, the journal scope, the Playground operation queue.
- Same steps, same order as ADR-0276 (admit, FIFO slot, transitions, apply, evidence, record,
  publish, reply); only the turns between them go when no step waits.
- Sync throw vs rejection is one class: a `*Now` result is only returned or handed to a helper,
  never awaited, chained or bound (`pnpm check:maybe-sync`); callers wanting a Promise use `later`.
  A return inside a `try` block is refused (its catch sees the throw, never the rejection; its
  `finally` runs before a Promise settles). The check reads names: it does not see a result
  under another name (an unannotated wrapper, a `VfsMutationGuard`-typed value, a destructured
  alias, a namespace import, a call inside a callback, a `*Now` handed to a helper's `final`) or
  outside `packages/workbench/src`; there each caller takes both (`guardVfsMutations`, the
  dispatcher).
- Idle is "nothing ahead, nothing in transit". One chokepoint: every project-VFS admission
  (guarded mutation, page commit, recoverable mutation, project replace) enters the package FIFO
  in the turn it is admitted, so FIFO order is arrival order at the gate. A barrier's held ones
  run when it opens, in arrival order, in that turn; one arriving meanwhile (a revision listener)
  joins the end of that list; an operation that takes its own barrier first (recoverable
  mutation, project replace) enters the FIFO in the barrier's critical step, ahead of what the
  barrier held (`owner-inline-write.fault.test.ts` › the barrier gate …). Main's gate (a Promise
  each waiter awaited, admission a turn before the FIFO) released them by jobs; a write arriving
  in between overtook them there too at some offsets, an idle write made it reachable by two
  terminals.

## Mechanism sweep (`fault-classes.md` §Class-kill)

The gate is not new: main's admission gate, now a list of waiters instead of a Promise
(`workers/admission-gate.ts`).

| Queue | Authority | Why the gate is not it |
|---|---|---|
| package FIFO (`package-acquisition-authority.ts`) | order of package-affecting work | a barrier there waits behind a running install; writes beside install scripts pass it |
| Playground catalog queue | catalog records | another authority; the gate's shape (list, run in the turn) is its |
| `InstallWindows` | writes beside a running install | per-root, decides passing, not admission |
| `barrierTail` | one barrier after another | orders barriers, not the writes they hold |

Rows for the gate's own classes (`owner-inline-write.fault.test.ts` › the barrier gate …): a
held write that throws (fails alone, the next applies); a barrier a released write requests
(holds the rest again, in order); a write a released write issues (after the rest); a project
replacement held at a barrier (enters the FIFO before a write held after it); close while
writes are held (refused as it opens, close settles); overlapping writes (do not starve a
barrier). Not new: back-to-back barriers keep
writes held, as on main.
- `VfsMutationGuard` (vfs package) already allowed `T | Promise<T>`; the sync-RPC dispatcher
  replies in the turn to a non-thenable.

## Consequences

- An idle guest write: 0 turns (was 19). Behind any queued operation (each FIFO kind, held child
  admission, project Save, barrier/consistent read, catalog op): a Promise, applied after it, as
  before (`owner-inline-write.fault.test.ts`).
- A refusal now (closed project, fatal owner, failed apply) is a sync throw where it was a
  rejection; `guardVfsMutations` and the dispatcher already carry both.
- When idle, publication runs in the write's turn, after apply returns: never inside the
  `FsSync` mutator (ADR-0275 §Context still holds); the reply still follows its publication
  (ADR-0275 §Corrections 2026-12-25).
- An idle guard opens its journal scope in the call's turn. An owner write issued after the
  call, while the guard's async apply runs, lands inside that scope: the page sees it only in
  the scope's one state frame (from before the scope through the last revision), as an ordinary
  write — unless its path is under the scope's intents: then the scope's reset names it (an open
  document there reopens), as for such a write during the async apply before. A failed guest apply
  rolls nothing back (applied evidence only, ADR-0276): the owner write's bytes and publication
  stand. Before, the same held for an owner write during an async apply; only the turn of
  the call is new.
- `publicationBarrier()` promises: every revision applied and every mutation admitted before
  it is published when it settles. It does not promise that nothing later is applied by the
  time its caller runs: a mutation waiting at its gate is admitted as the gate opens and, idle,
  may apply before the caller resumes (probe: apply @16, caller @17; main: caller @24, apply
  @26). A read that must exclude later writes uses `readConsistent` (FIFO slot). Archive export
  read the tree right after the barrier and exported a two-step write issued during it half
  applied; it now reads inside `readConsistent` (`playground-archive-integration.contract.test.ts`
  › never exports a two-step mutation … half applied).
- A shell redirect behind a guard writes what arrives in one turn as one mutation (`FileSink`);
  before, the pending guard batched it. A 1000-chunk `cat … > f`: 2 frames, as on main. A write
  to another redirect first sends the deferred one, so bytes keep the order they were written
  (`cat a missing b >> log 2>> log` as bash).
- `InstallWindows` (ADR-0309) drains by the same `loop`; a write an install keeps waiting is
  told `waits` in the turn its window drain finds nothing to pass, as before.
