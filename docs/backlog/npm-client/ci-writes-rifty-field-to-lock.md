---
area: npm-client
status: draft
title: npm ci writes nothing to package-lock.json; what rifty has to know of its substitutes lives in node_modules/.package-lock.json
created: 2026-12-23
why: npm ci never writes the lock; rifty's adds the field rifty where the project has a substituted package, because a saved tree reopened after a page load has its adapters from the lock on disk
user_story: As a developer who runs npm ci in a Vite project and then git status, I want a clean tree, but today package-lock.json shows a new field rifty
sources: [PR #1016, docs/adr/npm-client/0639-npm-owns-the-lock-s-packages-rifty-s-own-entries-go-to-rifty-packages.md]
code:
  - packages/npm-client/src/installer-lockfile-replay.ts
  - packages/workbench/src/workers/owner-package-state.ts
  - packages/workbench/src/workers/no-coi-saved-toolchain.ts
---

## Context

`updateSourceLockfile` with `frozen` keeps `packages` and adds `rifty` (trace and `rifty.packages`).
Read back from disk after a page load: `readPackageLock` (`owner-package-state.ts:264`, a trusted
tree's shadow plan) and `prepareSavedToolchain` (`no-coi-saved-toolchain.ts`). Without the field
Vite's esbuild has no adapter there.

npm keeps the tree it installed in `node_modules/.package-lock.json`, `npm ci` included. The same
place suits rifty's entries: they go with `node_modules`. The install stamp hashes
`package-lock.json` (ADR-0307), and Workbench with original npm already checks that file
(`owner-package-state.ts:271`).

Decided 2026-12-23: a change of its own, after PR #1085.

## Acceptance

- `npm ci` over npm's lock of a Vite project leaves `package-lock.json` byte for byte, on success
  and on failure.
- The project reopened after a page load builds with Vite, COI and no COI.
- `npm install` after that `npm ci` changes nothing in `packages`.
