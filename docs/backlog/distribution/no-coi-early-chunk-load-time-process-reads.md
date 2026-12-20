---
area: distribution
status: draft
title: Host code in a no-COI chunk asked beside the runner reads `process` at load, before or after the owner installs Node's
created: 2026-12-20
why: the no-COI owner asks for an op's chunk beside the runner (ADR-0620 `early(import(...))`); it evaluates when it lands, so CommonJS it reaches reads `process` as undefined on the first op and as the guest's `riftyProcess` on later ones, and host behavior (semver debug output, ignore's Windows path mode) follows load timing and the guest's env
sources: [docs/adr/distribution/0620-no-coi-ready-does-not-wait-for-what-runs-a-program.md, docs/adr/distribution/0622-the-no-coi-owner-s-entry-holds-its-composition.md]
code: [packages/workbench/src/workers/no-coi-toolchain-owner.ts, packages/workbench/src/glue/npm-shell-command.ts, packages/workbench/src/glue/npm-package-json.ts, packages/git/src/git-stash.ts]
---

## Question

Which carrier keeps host code in chunks asked beside the runner off the guest's globals at load:
a guard that fails on load-time reads of globals the install sets (PR #937's
`tools/checks/load-time-reads.mjs` is a reference), those imports made lazy, or evaluating the
chunk before install? And does a user path reach it (a guest env with `NODE_DEBUG=semver` or
`IGNORE_TEST_WIN32` visible to `riftyProcess.env` when the chunk lands)? Not reproduced.

## Context

Read from the code at `7aed0eea0` + map item 5 row 2 (static closure of the stock entry's chunks,
esbuild, minus the owner's start graph and the runner's): ESM sources in the project-command chunk
(`no-coi-project-command.ts`, asked in the `command` op) and the saved-toolchain chunk read no
global the install replaces at load (only `TextEncoder`/`TextDecoder`). CommonJS they import at
top level evaluates at landing:

- `semver@7.8.4/internal/debug.js:3-6`: `process.env.NODE_DEBUG` matching `semver` turns on
  `console.error('SEMVER', …)`. Reached by `glue/npm-shell-command.ts:35`
  (`semver/ranges/intersects.js`) and `glue/npm-package-json.ts:3-5`.
- `ignore@5.3.2/index.js:615-619`: `process.env.IGNORE_TEST_WIN32 || process.platform === 'win32'`
  → Windows path mode. Reached through isomorphic-git (`@riftydev/git`, shell `commands/git.ts`).
- `ignore@7.0.5/index.js:765-767`: `process.platform === 'win32'`, via `packages/git/src/git-stash.ts`.

`installProcessGlobals` (`runtime-js/src/builtins/process.ts:971`) sets `globalThis.process`
when the program installs; before it the owner realm has none. The first op's chunk can land
before install (reads undefined, defaults), a later op's after it (reads the guest's).
