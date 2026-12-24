---
area: npm-client
status: draft
title: A removed package stays in node_modules while a skipped package for another platform depends on it
created: 2026-12-24
why: the lock keeps what a skipped optional package needs, and the cleanup takes the lock for the list of what is on disk
user_story: As a developer removing a package, I want it gone from disk as in npm, but today it stays importable if an optional package for another OS lists it as a dependency
sources: [PR #1087 review round 3]
code:
  - packages/npm-client/src/installed-tree-cleanup.ts
  - packages/npm-client/src/installer-lockfile-replay.ts
---

## Context

Local registry, npm 11.21.3: `dependencies: {branch}`, `optionalDependencies: {aix-only}`; `aix-only` has
`os: ["aix"]` and depends on `branch`, which needs `leaf`. `npm uninstall branch`: npm leaves an empty tree;
rifty keeps `branch` and `leaf` and says another package still needs `branch`. A clean `npm install` from
that lock installs neither. Dropping `branch` by hand and `npm install` does the same.

## Next

The entries of a package skipped for its platform must not count as installed. Not enough: "whatever this
install placed". An optional package whose tarball cannot be fetched now is skipped too, and its working
copy on disk has to stay.
