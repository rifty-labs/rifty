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
  A return inside a `try` block, or in a `catch` a `finally` follows, is refused (its catch sees
  the throw, never the rejection; its `finally` runs before a Promise settles); a parenthesized
  callee is the callee. The check reads names: it does not see a result
  under another name (an unannotated wrapper, a `VfsMutationGuard`-typed value, a destructured
  alias, a namespace import, a call inside a callback, a `*Now` handed to a helper's `final`) or
  outside `packages/workbench/src`; there each caller takes both (`guardVfsMutations`, the
  dispatcher).
- Idle is "nothing ahead, nothing in transit". One chokepoint: every project-VFS admission
  (guarded mutation, page commit, recoverable mutation, project replace) enters the package FIFO
  in the turn it is admitted, so FIFO order is arrival order at the gate. A barrier's held ones
  run when it opens, in arrival order, in that turn; one arriving meanwhile (a revision listener)
  joins the end of that list; an operation that takes its own barrier first (recoverable
  mutation, project replace) takes its place in that list at its call, its barrier holding the
  gate: after what is held already, before what arrives after (`owner-inline-write.fault.test.ts`
  › the barrier gate …). A consistent read takes its FIFO slot in its barrier's critical step: a
  write held at the gate is not admitted, the read does not see it (as on main). Main's gate (a Promise
  each waiter awaited, admission a turn before the FIFO) released them by jobs; a write arriving
  in between overtook them there too at some offsets, an idle write made it reachable by two
  terminals.

## Entry points into the project VFS

Rows: `owner-inline-write.fault.test.ts` (F) › the barrier gate … unless named. Every ordered pair
of the gate's entries (guest, PTY shell, commit, recoverable mutation, replace, consistent read) ×
gate state at the first's arrival (idle, held by a barrier, opening: issued by a released write's
publication while another held write is still in the gate's list, FIFO busy, install window open)
× the second's offset (same turn, 1 microtask, 5, a task; measured) — 696 cells (a PTY redirect
cannot arrive inside the synchronous open) — applies in arrival order but for two named exceptions
(`project-vfs-arrival-order.fault.test.ts`), each excusing a cell only if it explains every pair
applied against arrival, and pinned to the exact cells it excuses: `read-slot` (a consistent read
takes its slot in its barrier's critical step, before an entry still held at the gate, including a
replace / recoverable mutation its own barrier holds; never before another read; 63 cells) and
`window-pass` (a write beside a running install's scripts passes a replace waiting for that
install, ADR-0309; 19); both as on main. New reach of `read-slot`: a read issued synchronously by a
revision listener while the gate opens does not see the writes still in its list (main admitted
them all before any publication); no prod listener reads in its call (SCM refresh defers on its
tail). The test also pins the project VFS surface and the admission names in its source, and each
call into the package FIFO beside the gate, per file.

| Entry | Where | Reaches the FIFO | Row |
|---|---|---|---|
| guest / child-guard write | `workbench-owner-child-vfs.ts:67` → `mutationGuard` (`workbench-project-vfs.ts:483`) | in its admission's turn, through the gate | F › a write held at a barrier is applied before one that arrives as the barrier opens |
| owner PTY shell, session `sh` | `workbench-project-runtime.ts:354` → `mutationGuard` | same | F › a redirect keeps exactly the lines its loop wrote … |
| page commit | `handleCommit` (`workbench-project-vfs.ts:613`, gate at `:695`) | in its admission's turn, through the gate | F › a page commit held at a barrier enters the FIFO before a write held after it |
| recoverable mutation | `workbench-project-vfs.ts:495` (no prod caller) | its place at the gate taken at the call | F › a recoverable mutation held at a barrier …; › a write held at a barrier enters the FIFO before a replacement or recoverable mutation requested after it |
| project replace = archive import | `playground-archive-integration.ts:430` → `workbench-project-vfs.ts:514` | same | F › a project replacement held at a barrier …; › a write held at a barrier enters the FIFO before a replacement … |
| archive export, SCM reads | `playground-archive-integration.ts:416`, `playground-session-tools-owner.ts:229` → `readConsistent` (`:292`) | its barrier's critical step | `playground-archive-integration.contract.test.ts` › never exports a two-step mutation …; F › a consistent read requested while a write is held … |
| SCM writes | `playground-session-tools-owner.ts:347` `mutateScm` | package FIFO at its call; not through the gate (as on main) | — not a project-VFS admission; backlog `playground/scm-mutations-bypass-project-vfs-admission` |
| session tools flush / SCM settle / `beforeExit` | `playground-session-tools-owner.ts:215,219,426`, `workbench-project-runtime.ts:480` | barrier only, no FIFO slot | F › stays queued … › a publication barrier and a consistent read |
| template `node_modules` seed, starter initial commit, armed archive recovery | `owner-package-state.ts:566`, `workbench-owner-runtime.ts:634`, `playground-archive-integration.ts:362` | package FIFO at project open, not through the gate (as on main) | — before the project VFS serves writes |
| install, ensure, reset, project switch | package FIFO `dispatch` (`package-acquisition-authority.ts`) | at dispatch; not through the gate (as on main) | F › stays queued behind … (each kind) |
| writes beside install scripts | `InstallWindows` inside the FIFO entry | in the turn the window passes them | F › a write during install scripts passes the install in its turn … |
| close | `workbench-project-vfs.ts:764` | refuses; held writes, a held recoverable mutation or replacement refused as the gate opens | F › close while writes are held …; › close right after a held recoverable mutation …; › close right after a held replacement …; › close waits for an admitted queued write … |
| durability, snapshot, reads | `handleFrame` (`:718`…) | no admission | — |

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
(holds the rest again, in order; one arriving meanwhile after them); a write a released write
issues (after the rest); a commit, replacement or recoverable mutation held at a barrier
(enters the FIFO before a write held after it, after one held before it); close while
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
- `close()` right after a held `recoverableMutation` rejects with its `ClosedHandleError`; main
  resolved (it took no place before its barrier). Its place is taken at the call, so close
  waits for it as for a held guest write, which main also rejected. A replacement held so is
  refused and close settles, as on main. No prod caller today (F › close right after …).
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
  to another redirect first sends the deferred one (and one that sending made deferred), so bytes
  keep the order they were written (`cat a missing b >> log 2>> log` as bash) behind a guard that
  answers in its turn. Behind one that answers later each redirect keeps its own order, across
  redirects as on main (backlog `shell/bash-line-differences`, `cmd >> f 2>> f`). Killed or ended,
  idle or behind a guard, the file holds exactly the lines written (`owner-inline-write.fault.test.ts`
  › a redirect keeps exactly the lines …), also for two shells of one realm, one killed, one behind
  a guard that holds (› two shells of one realm …): the deferral is per sink and sent on any
  other sink's write, never waits on another's guard. Not bash: a read in the same command's turn does not
  see that turn's deferred bytes (`cat missing log 2>log` prints nothing); main's guard never
  answered in its turn, so it did not either; under a guard that does (shell embedders), main
  did. Backlog `shell/redirect-behind-guard-differs-from-bash`. Contract of the deferral: what an
  unguarded sink writes, bar the number of mutations — generated scripts over 1–3 sinks, reused
  buffers, five guards, kill (`shell/tests/file-sink-equivalence.test.ts`; main passes it too).
- `InstallWindows` (ADR-0309) drains by the same `loop`; a write an install keeps waiting is
  told `waits` in the turn its window drain finds nothing to pass, as before.
