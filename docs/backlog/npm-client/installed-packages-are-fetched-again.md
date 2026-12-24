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
- optional package, `npm install`: it goes on without it, and takes no package off the disk in that run, nor
  a command whose package is there. rifty does not know what the package needs or where its copy is. So what the new tree
  leaves out stays: a package that left the lock stays for good, since no later lock names it;
- optional package, `npm uninstall`: refused before it writes, `EOPTIONALNOTFETCHED`. Without removing files
  it would say `removed` and leave the package.

Rows: `tests/integration/npm-uninstall.parity.test.ts`, "not fetched". The same where a dist-tag asks for it
(`dist-tag-dependency-spec-replay`), with the registry up too.

What is left:

- the lock such an install writes may not have the package. The next `npm install`, with the registry
  up, fetches nothing for it, and can take a nested copy of it, or what only it needs, off the disk;
- an optional package of the project's own, over a lock that fits: a bare `npm install` fails with
  `EBROKENLOCK … unreached-entries` when its tarball does not come. Nothing is lost; npm goes on. Older than the
  cleanup;
- another version can take the place of the missing package, or of what it needs; `main` does it too. Two
  programs below;
- an Eddy bundle does not say what did not come. One without an optional package that is not installed is
  taken, and what package.json no longer needs is removed, as npm does;
- the native packages rifty skips are not "not fetched": they leave with their lock entry.

## Two programs, red rows of #1410

Owner: #1410. Arborist keeps the place of an optional package that did not come, so no other version takes it.
npm 11.21.3 keeps the package in both.

1. `outer` optionally needs `inner@1`, which needs `leaf@1.0.0`. Install `outer`; empty the tarball cache; `inner` does
   not come; `npm install exact`, which needs `leaf@1.1.0`. npm: `node_modules/leaf` stays 1.0.0, `exact` gets its own.
   rifty: `node_modules/leaf` is 1.1.0, and `inner`, still on disk, loads that.
2. `dual` has `optionalDependencies: {trio: 1.0.0}` and `peerDependencies: {trio: 1.1.0}`, the project has `trio@2.0.0`.
   `trio@1.0.0` does not come; `npm install`. npm: `dual/node_modules/trio` stays 1.0.0. rifty puts 1.1.0 there, and the
   next install fails with `EINSTALLPATHCONFLICT`; over npm's lock the first one does, with everything fetched too. If the
   kept place alone does not close it: follow no peer whose name is among the package's own dependencies, as
   Arborist.

## Next

Take an installed package from `node_modules`, required ones too. Its files are the user's to edit, and
shims and substitutions change them, so the lock and the cache need another proof than the tarball's
integrity. A version for optional packages alone was written and dropped in PR #1087 for that reason.
First see whether #1410 (npm's own Arborist) closes it.
