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
- `VfsMutationGuard` (vfs package) already allowed `T | Promise<T>`; the sync-RPC dispatcher
  replies in the turn to a non-thenable.

## Consequences

- An idle guest write: 0 turns (was 19). Behind any queued operation (each FIFO kind, held child
  admission, project Save, barrier/consistent read, catalog op): a Promise, applied after it, as
  before (`owner-inline-write.fault.test.ts`).
- A refusal now (closed project, fatal owner, failed apply) is a sync throw where it was a
  rejection; `guardVfsMutations` and the dispatcher already carry both.
- When idle, publication runs in the write's turn, after apply returns: never inside the
  `FsSync` mutator (ADR-0275 §Context still holds); the reply still follows its publication.
  It bends ADR-0275 §Consequences "Publication is asynchronous" for an idle write: open, with
  the owner, before this ADR is accepted.
- #1535's `InstallWindows` drain must use the same `loop` on merge.
