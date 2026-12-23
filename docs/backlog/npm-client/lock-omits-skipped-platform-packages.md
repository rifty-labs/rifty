---
area: npm-client
status: draft
title: package-lock.json has no entries for the platform packages rifty skips, so real npm ci refuses it
created: 2026-12-23
why: npm records every optional platform package (@rollup/rollup-*, @biomejs/cli-*, @esbuild/*, lightningcss-*) in the lock on any host; rifty records only what it installs, so a lock it wrote or upgraded in fails on the developer's machine and in CI
user_story: As a developer who runs npm install rollup@4.40.0 in rifty and commits package-lock.json, I want npm ci on Node to take it, but today it fails with EUSAGE Missing @rollup/rollup-…
sources: [PR #1016 review round 3, docs/adr/npm-client/0639-npm-owns-the-lock-s-packages-rifty-s-own-entries-go-to-rifty-packages.md]
code:
  - packages/npm-client/src/installer-lockfile-replay.ts
  - packages/npm-client/src/installer-walk.ts
---

## Context

Live registry, 2026-12-23, npm 11.21.3, Node 24.16.0. Entries npm already had stay (ADR-0639); an
install that resolves the parent anew drops the old ones and writes none:

| Command in rifty | rifty's lock | real `npm ci` |
|---|---|---|
| `rollup` 4.30.0 → 4.40.0 over npm's lock | no `@rollup/rollup-*` | `EUSAGE Missing: @rollup/rollup-android-arm-eabi@4.40.0 …` |
| `@biomejs/biome` 2.0.0 → 2.1.0 over npm's lock | no `@biomejs/cli-*` | `EUSAGE Missing: @biomejs/cli-darwin-arm64@2.1.0 …` |
| `lightningcss@1.32.0`, no lock | no `lightningcss-*` | passes; `require('lightningcss')` throws `MODULE_NOT_FOUND` |

The walk reads the packument of a skipped package before it skips it, so its manifest is at hand; npm
also records the package's own dependencies.

## Acceptance

- Each row: the lock's `packages` equals npm's, and real `npm ci` takes it.
- rifty's `npm ci` over that lock installs what it installs today.

Taken with the planned tree calculation before download; see `eddy-drops-existing-lock-pins.md`.
