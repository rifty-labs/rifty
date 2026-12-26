---
area: perf
status: draft
title: Claim discovery makes three failing lstat lookups for every new file an install writes
created: 2026-12-26
why: Every new file a guest install writes costs the owner three extra store lookups that each end in a thrown ENOENT; whether that is measurable in a user's browser is not known.
sources: [docs/process/traps.md]
code: [packages/workbench/src/glue/package-mutation-executor.ts, packages/workbench/src/glue/vfs-entries.ts, packages/vfs/src/links.ts]
---

## Context

Observed in a `VfsError` count run on 2026-12-26. Every `VfsError` construction was counted in the COI owner and the guests over eight install rows: npm cold, `ci`, no-op and vite; pnpm cold, no-op, frozen and vite. The rows ran against the local replay registry with persistence `required`. The artefacts are off-repo (`~/rifty-npm-pnpm-research/speed-2026-12-26/vfs-error-counts/report.md`). The tree was PR #1634's head; that PR changed nothing on this path, and it was closed unmerged.

On main `3a3ec1b70c`, `discoverPackageMutationTransitions` (`package-mutation-executor.ts:477`) runs for each guarded guest write and probes a new file three times. Each probe is a store `lstatSync` that throws `ENOENT`:

1. `physicalIntent` → `physicalPath` → `linkView(fs).canonical`. The walk `lstat`s the final name (`links.ts:241`) and catches `ENOENT` at the last name, because `write` and `copy` follow a final link.
2. `scanStampRoots` → `lstatOrNull` (`vfs-entries.ts`: try/catch over `lstatSync`).
3. `plainPath` → `lstatOrNull` again. A copy reaches it only as a write: the namespace turns a copy from a private area, such as pnpm's store, into `{ kind: 'write' }` (`project-terminal-namespace.ts:558-560`). A copy inside the project probes twice.

Summed over the eight rows:

| method | new files (target missing) | owner `VfsError`s |
|---|---|---|
| `fs.writeChunk` | 1,856 | 5,568 (3 × 1,856) |
| `fs.copyFile` | 1,806 | 5,418 (3 × 1,806) |

Those errors are thrown at a median stack depth of 67. Together that is about 60 % of the owner's errors from mutating fs RPCs (18,265). With the same function's misses on `mkdir`, `symlink` and `rename`, the raw rows give 13,245, about 72 %.

What to count here is the three store lookups per write, not the error frames. In a Worker at depth 67, a framed error costs 1.4 µs with no inspector attached (best of 7, 2026-12-26; the count run's median is 1.8 µs). So ~11k errors come to ~15–20 ms over the eight rows. The 14.2–14.6 µs measured under Playwright is an inspector artefact (traps `inspector-error-construction-tax`).

Dedup: `perf/workbench-guest-write-cost-grows-with-project` (publication per revision) and `perf/child-fs-write-publication-coalescing` (publication per chunk) cover other per-write owner work. `perf/no-coi-bench-run-uninspected` covers the inspector's cost in another bench. No item, trap or declined concept names claim discovery's probes.

## Question

Does a write that skips these probes give a measurable gain on an install in a browser without CDP? The probes are: the walk's final-name `lstat`, and the two `lstatOrNull` calls on the same path.
