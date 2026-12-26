---
area: playground
status: draft
title: The owner sync-RPC handler tests run over a stand-in package mutation executor
created: 2026-12-26
why: The rows that prove guest writes through the owner's fs handlers use a test-local `PackageMutationExecutor` that is never synchronous and resolves claims its own way, and six of them use a guard no production code calls. What they prove is that path, not the owner's (AGENTS.md §Fidelity, "No mocking what we build").
sources: [docs/adr/perf/0667-an-owner-write-whose-every-stage-answers-synchronously-is-answered-in-its-turn.md, AGENTS.md]
code: [packages/workbench/src/glue/owner-sync-runtime-handlers.test.ts, packages/workbench/src/glue/package-mutation-executor.ts]
---

## Context

On main `3a3ec1b70c`, `harness()` in `owner-sync-runtime-handlers.test.ts` builds its `PackageMutationExecutor` with the file's own `mutationExecutor()` (`:63`), not with `createPackageMutationExecutor` (`package-mutation-executor.ts:74`), which the owner uses (`owner-package-state.ts:554`). The stand-in differs from the real executor in three ways:

- **Never synchronous.** `guardedMutationNow` returns `this.guardedMutation(intents, async () => mutate(), …)`, so a write is never applied or answered in its turn. ADR-0667 answers an idle write in its turn; the stand-in always takes the queued path.
- **Its own claims.** `resolveTransitions` is `packageMutationTransitionsForProjects(intents, [PROJECT])`. The real one is `discoverPackageMutationTransitions(fs, knownProjects, …)`, which does physical paths through links, stamp scans and replaced parents, after `assertPortableVfsMutationIntents`.
- **Missing parts.** It has no `staysOutOf`, no `waits` and no `replace-contents` scope.

The ADR-0667 in-turn path itself is pinned elsewhere, on the real executor: `owner-inline-write.fault.test.ts` over `test-fixtures/owner-inline-stack.ts`.

The rows of `describe('owner sync runtime package mutation guard')` also differ in their guard:

- `:256` and `:293` build `harness({ projectPublication: true })`. Their guard is the owner's: `createWorkbenchOwnerChildVfsMutationGuard` → project VFS `mutationGuard` → `guardedMutationNow` (`workbench-owner-child-vfs.ts:50`, `workbench-project-vfs.ts:349`, wired by `workbench-owner-runtime.ts:504`). Only the executor under it is the stand-in.
- `:332`–`:428` build `harness()`. Their guard is `applyPackageAwareVfsMutations` (`package-mutation-executor.ts:576`, "legacy bootstrap compatibility"), which no production file calls. It goes through `guardedMutation`, which is asynchronous on the real executor too (`later(…)`, `:164`). Neither the owner's guard nor its in-turn path is in these rows, whichever executor they run over.

| row | what it does not prove about the owner |
|---|---|
| publishes a real child rename state before the sync-RPC success reply (`:256`) | the order when the write is answered in its turn (stand-in executor) |
| returns an RPC error and fatally ends the owner when publication fails (`:293`) | the same, for the fatal path |
| fences a child `package.json` write through package trust transition (`:332`) | the owner's guard, and the claim discovery of the real executor |
| applies a child `node_modules` write without any trust transition (`:346`) | as above |
| revokes before an ancestor `rm` / `rename` (`:359`) | as above |
| leaves an unrelated child path synchronous with package trust unchanged (`:376`) | as above, and "synchronous": `roundTrip` (`:132`) pumps and then awaits the reply, so no row here can tell an in-turn answer from a queued one |
| parks an external child tree write behind an in-flight terminal install (`:392`) | as above, with `staysOutOf` present (the path is under `node_modules`) |
| returns the exact revoke proof failure (`:428`) | as above |

The twin-cache rows outside the `describe` (`:469`, `:483`) use the same harness. Their `EROFS` comes before the executor (`workbench-owner-child-vfs.ts:26`), so the stand-in does not matter there.

Observed while building closed PR #1634. There, a row moved to `createPackageMutationExecutor` answered an idle `mkdir` in its turn only after `projectVfs.publicationBarrier()`. Before that barrier, the setup writes' publication held the gate. That was measured on that PR's tree; the rows in question were never merged.

Dedup: `playground/raw-child-mutation-project-scope` cites the same test file for another gap, ownership of raw child writes. No item, trap or declined concept names the stand-in.

## Question

Which of these contracts (trust fencing and revoke, publication order, fatal end, parking) are proven anywhere on the owner's own guard and executor? And does any of their outcomes change on the in-turn path?
