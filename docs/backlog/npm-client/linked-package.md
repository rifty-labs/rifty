---
area: npm-client
status: draft
title: A tree npm closes with a link is refused
created: 2026-12-24
why: npm ends a version cycle (`ca@1 → cb@1 → ca@2 → cb@2 → ca@1`) with a `link` entry; rifty's installer writes no links
sources: [ADR-0665, PR #1073 review]
code: [packages/npm-client/src/install-packages.ts, packages/npm-client/src/ideal-tree.ts]
---

## Context

`NotImplementedError('npm-client.linked-package')`, before anything is written
(`tests/integration/npm-placement.parity.test.ts`, "a cycle through two versions"). A lock with a
`link: true` entry is refused the same way. The VFS has symbolic links (ADR-0596); what is missing is
the linker's side and reading `node_modules` through a link. No published package seen with such a
cycle. `file:` dependencies (`npm-client/tar-symlink-and-nonregistry-dep-tracking`) and workspaces
(`npm-client/npm-workspaces`) need the same.
