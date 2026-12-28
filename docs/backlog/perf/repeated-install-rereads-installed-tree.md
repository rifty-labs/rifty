---
area: perf
status: draft
title: rifty's npm install over its own installed tree reads 9.58 MB and rewrites files
created: 2026-12-28
why: a second `npm install` with nothing to change still reads 9.58 MB through the VFS and writes again; npm 11.21.3 over its own tree (another, 5-package project) writes two lockfiles and prints "up to date"
user_story: As a developer who types `npm install` again (or whose Run installs again) in a project already installed, I want it to finish without re-reading the tree, but today it reads 9.58 MB and prints "installed 19 package(s)"
sources:
  - /home/user/rifty-npm-pnpm-research/stamp-removal-2026-12-28/calls/ (probe-calls.ts, four JSON runs, README)
  - docs/backlog/npm-client/installed-packages-are-fetched-again.md (network side; this item is the VFS side)
code:
  - packages/npm-client/src/install-packages.ts
  - packages/workbench/src/glue/npm-shell-command.ts
---

## Context

Measured 2026-12-28 for PR #1789's cost (before: 5986bd4c59, at: 905f9e4906). Proxy counting external
calls per method on `createMemoryFs()`'s `vfs` and `fsSync`, wiring as `riftyProject`
(`createInstallClaimFs`, `createInstallStampAuthority`, `createNpmShellCommand`, `runtimeTier: 'coi'`).
Registry: `startRegistryServer`, lock lane `tests/registry-locks/bu-vite8` (vite 8.0.16, 19 packages,
commands `nanoid`, `rolldown`, `vite`). Phase 1: cold `npm install` (lock, no `node_modules`). Phase 2:
`npm install` again. Two runs per commit, separate processes: identical counts.

Phase 2, both commits print `npm: installed 19 package(s)`:

| method | before | at #1789 |
|---|---|---|
| vfs.exists | 87 | 87 |
| vfs.readFileText | 55 | 55 |
| vfs.readdir | 36 | 37 |
| vfs.writeFile | 26 | 23 |
| vfs.readFile | 21 | 24 |
| vfs.mkdir | 9 | 9 |
| vfs.chmod | 6 | 3 |
| vfs.rm | 4 | 4 |
| vfs.readlink / vfs.symlink | 0 / 0 | 3 / 3 |
| vfs.stat | 2 | 2 |
| fsSync (existsSync 20, readFileBytesSync 13, statSyncOrNull 8, writeFileSync 3, utimes 2, mkdirSync 1, rmSync 1, statSync 1) | 49 | 49 |
| **total** | **295** | **299** |
| bytes via vfs.readFile | 9,579,791 | 9,583,540 |
| bytes via readFileText / fsSync.readFileBytesSync | 153,459 / 95,710 | same |

Phase 1 for scale: 562 calls on both commits, 30,785 / 34,534 bytes via `vfs.readFile`. So phase 2
reads ~310× (before) / ~280× (at) the cold install's `vfs.readFile` bytes. Not measured: which reads these are (whole
package files by size suggests a content walk), and npm's counts over the same tree.

npm 11.21.3 over its own tree with nothing to change (another project: the 5-package fixture
`tests/browser-unit/fixtures/npm-two-installers.ts`, traced with a preload over `fs`,
`/home/user/rifty-npm-pnpm-research/stamp-removal-2026-12-28/trace/trace-native.txt`): `mkdir -p <project>`, writes `package-lock.json` and
`node_modules/.package-lock.json`, prints `up to date`.

## Question

- What does phase 2 read 9.58 MB for, and what does it rewrite when nothing
  changes (`vfs`: 23–26 writes, 4 rm; `fsSync`: 3 writes, 1 rm)? Trace per path first.
- Should rifty's npm print npm's `up to date` there? Its output is not npm's today on any install;
  decide with `docs/backlog/npm-client/installed-packages-are-fetched-again.md`, whose Next (the
  record decides what is there) may remove the reads.

## Challenge

challenge: none yet — factual capture.
