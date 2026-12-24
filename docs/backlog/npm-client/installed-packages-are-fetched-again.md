---
area: npm-client
status: draft
title: npm install and npm uninstall fetch packages that are already installed
created: 2026-12-24
why: npm fetches nothing for what node_modules already has; rifty fetches every package of the tree its tarball cache lacks, so a change of one package depends on the registry answering for the others
user_story: As a developer with an installed project and a registry that fails for one package, I want `npm install <pkg>` and `npm uninstall <pkg>` to work from node_modules as npm does, but today the first leaves old copies on disk and the second is refused
sources: [PR #1087, its merge look]
code:
  - packages/npm-client/src/installer-walk.ts
  - packages/npm-client/src/installed-tree-cleanup.ts
---

## Context

A template project comes with `node_modules` and no tarballs, so the first change fetches the whole tree.
A tarball that does not come:

- required package: the command fails, nothing changes on disk;
- optional package, `npm install`: it goes on without it, and takes nothing off the disk in that run, neither
  files nor commands. rifty does not know what the package needs or where its copy is. So what the new tree
  leaves out stays: a package that left the lock stays for good, since no later lock names it;
- optional package, `npm uninstall`: refused before it writes, `EOPTIONALNOTFETCHED`. Without removing files
  it would say `removed` and leave the package.

Rows: `tests/integration/npm-uninstall.parity.test.ts`, "not fetched". The same where a dist-tag asks for it
(`dist-tag-dependency-spec-replay`), with the registry up too.

What is left:

- the lock such an install writes does not have the package. The next `npm install`, with the registry
  up, fetches nothing for it, and can take a nested copy of it, or what only it needs, off the disk;
- an optional package of the project's own, over a lock that fits: a bare `npm install` fails with
  `EBROKENLOCK … unreached-entries` when its tarball does not come. Nothing is lost; npm goes on. Older than the
  cleanup;
- the native packages rifty skips are not "not fetched": they leave with their lock entry.

## Next

Take an installed package from `node_modules`, required ones too. Its files are the user's to edit, and
shims and substitutions change them, so the lock and the cache need another proof than the tarball's
integrity. A version for optional packages alone was written and dropped in PR #1087 for that reason.
First see whether #1410 (npm's own Arborist) closes it.
