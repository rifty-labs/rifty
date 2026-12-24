---
area: npm-client
status: draft
title: After git pull a removed package stays in node_modules while a skipped platform package depends on it
created: 2026-12-24
why: a full replay keeps the lock entries of a skipped optional package and of what it needs, and the cleanup takes the lock for the list of what is on disk
user_story: As a developer who pulled a package.json and lock without a package, I want `npm install` to remove it as npm does, but today it stays importable if a skipped platform package lists it as a dependency
sources: [PR #1087 review round 3 and the look at its merge]
code:
  - packages/npm-client/src/installed-tree-cleanup.ts
  - packages/npm-client/src/installer-lockfile-replay.ts
---

## Context

Local registry, npm 11.21.3: `dependencies: {branch}`, `optionalDependencies: {aix-dep}`; `aix-dep` has
`os: ["aix"]`, `cpu: ["ppc64"]` and depends on `branch`, which needs `leaf`. Installed by rifty; then
package.json and the lock become what real `npm uninstall branch` leaves, and `npm install` runs: npm
leaves an empty tree, rifty exits 0, says `installed 0 package(s)` and keeps `branch` and `leaf`.

`npm uninstall branch` in rifty is right (row in `tests/integration/npm-uninstall.parity.test.ts`): there
only a skipped package that is on disk keeps its entries.

## Next

The same rule for the cleanup of a full replay: its entries stay in the lock, as npm's do, but do not
count as installed. A package on disk whose tarball cannot be fetched now has to stay.
