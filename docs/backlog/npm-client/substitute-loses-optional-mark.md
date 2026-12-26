---
area: npm-client
status: draft
title: A substitute that npm's lock has as optional loses its `optional` mark
created: 2026-12-25
why: rifty's lock of a project with `sass-embedded` differs from npm's in three marks; a program that reads `optional` from it, or npm itself with `--omit=optional`, takes `sass` for a required package
sources: [tests/browser-unit/sass-vite-contract.spec.ts]
code: [packages/npm-client/src/install-tree.ts]
---

## Context

`sass-embedded@1.100.0` has optional packages that depend on `sass`, so npm's lock names `sass`, `chokidar`
and `readdirp` with `"optional": true`. Rifty gives Arborist a required edge from `sass-embedded` to its
twin; the edge leaves the final lock (`finished`), the marks worked out with it stay. The rest of the lock
equals npm's: vite 7.3.6 with sass-embedded 1.100.0, against npm 11.21.3 run in the nightly row on the same
project, 2026-12-25. The same since ADR-0665.

## Question

On replay Arborist reads the marks from the lock: a `sass` marked optional must still fail the install when
its archive does not come (`leaveOut`, `install-packages.ts`).
