---
area: perf
status: draft
title: One file-system miss in a Workbench guest builds four error objects
created: 2026-12-26
why: An expected miss (a probe for a file that is not there) is common in an install; each one builds four errors with stack frames in the guest, and whether that is measurable in a user's browser is not known.
sources: [docs/process/traps.md, docs/backlog/runtime-js/raw-vfs-error-reaches-program.md]
code: [packages/kernel/src/ipc/sync-client.ts, packages/runtime-js/src/ipc/sync-rpc-fs.ts, packages/workbench/src/workers/project-terminal-namespace.ts, packages/runtime-js/src/builtins/fs-errors.ts, packages/runtime-js/src/builtins/fs.ts, packages/runtime-js/src/builtins/fs-links.ts]
---

## Context

On main `3a3ec1b70c`, a guest `node:fs` call that misses on the owner's store (`statSync('nope')` over sync-RPC) makes, in the guest:

1. a plain `Error` from the reply's fields: `SyncRpcClient.exchange` (`sync-client.ts:147`);
2. a `VfsError` carrying (1) as `cause`: `restoreTransportVfsError` (`sync-rpc-fs.ts:53`);
3. a `VfsError` with the path in guest terms and (2) as `cause`: `namespaceError` (`project-terminal-namespace.ts:33`), called by `ProjectTerminalFsSync.run` (`:186`) through `rethrowNamespaceError` (`:62`);
4. the Node-shaped error the program gets: `toNodeFsError`/`withSyscall` → `fsError` (`fs-errors.ts`).

Counts come from the same 2026-12-26 run as `perf/package-claim-discovery-lstat-misses-per-write`: eight install rows, artefacts off-repo in `~/rifty-npm-pnpm-research/speed-2026-12-26/vfs-error-counts/report.md`. Summed over the rows:

| guest error | count |
|---|---|
| plain `Error` from (1), one per transport error (not counted) | 17,716 |
| transport `VfsError`s (2) | 17,716 |
| namespace re-wraps (3) | 17,730 |

Of the re-wraps, 14 wrap an `ENOENT` the namespace threw itself for an absent mount (`:356`, `:398`), with no (1) or (2) behind them. Errors (2) and (3) are 95 % of the guests' `VfsError`s (37,299). The guests' errors were thrown at median stack depths of 21–31. In Chromium with no inspector attached, a framed error at depth 31 costs 0.7–0.9 µs (best of 7, 2026-12-26). The count run's medians are 1.1 µs at depth 21 and 1.4 µs at depth 31. Under Playwright the figure is several times higher and is an artefact (traps `inspector-error-construction-tax`).

A miss that a program never sees thrown builds the same objects. `statSync(p, { throwIfNoEntry: false })` and `lstatSync` (`fs.ts:362`, `fs-links.ts:41`) run the throwing lookup and only then catch the error. Probe, 2026-12-26, main `3a3ec1b70c`. It was an ad-hoc vitest, not committed. It used real `SyncRpcClient` → owner handlers and counted errors in the guest Worker by accessors for `name`/`code` on `Error.prototype`. The namespace layer was absent, so the chain is (1), (2) and (4):

| call (missing path) | rifty guest: errors with frames | Node v24.16.0, µs per call at stack depth 150, `stackTraceLimit` 200 |
|---|---|---|
| `existsSync` | 0 | 0.41 |
| `statSync(p, { throwIfNoEntry: false })` | 3 | 0.45 |
| `lstatSync(p, { throwIfNoEntry: false })` | 3 | — |
| `statSync(p)` (throws) | 3 | 74.7 (one `new Error` there: 69.2) |

The Node timings show that Node builds no error for `throwIfNoEntry: false`. They are taken at a deep stack only to show that, not as a cost. `SyncRpcFsSync.statSyncOrNull` (`sync-rpc-fs.ts:134`) exists; ADR-0083 rejected try/catch around `statSync` as a throw on the hot path for each miss.

Errors (2) and (3) never reach a program when the call goes through `withSyscall`. Other exits are listed in `runtime-js/raw-vfs-error-reaches-program`.

Dedup: `perf/reference/child-fs-rpc-hot-path.md` names transported `VfsError`s only as a fault row. `perf/no-coi-bench-run-uninspected` covers the inspector's cost in another bench. No item, trap or declined concept counts the objects per miss.

## Question

Does building fewer of these objects per miss give a measurable gain on an install in a browser without CDP?
