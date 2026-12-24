---
area: npm-client
status: draft
title: npm install does not install the project's own `peerDependencies`
created: 2026-12-24
why: npm installs the required peers of package.json like dependencies; rifty never reads the section, so a package is silently missing, or npm's own lock is refused
user_story: As a library author whose package.json names `react` only in `peerDependencies`, I want `npm install` to put it on disk, but today my code fails with Cannot find module 'react' after an install that reported success
sources: [PR #1087 review 2026-12-24]
code:
  - packages/npm-client/src/installer-request.ts
  - packages/npm-client/src/installer-walk.ts
---

## Context

npm 11.21.3 against rifty over one local registry, `leaf@1.1.0`, `branch@1.0.0` (needs `leaf`):

| package.json | command | npm | rifty |
|---|---|---|---|
| `peerDependencies: {leaf}` | `npm install`, no lock | `leaf` | **silent, exit 0**: nothing |
| the same | `npm install` over npm's lock | `leaf` | refused: `EBROKENLOCK … unreached-entries (node_modules/leaf)` |
| `devDependencies: {branch}`, `peerDependencies: {branch, leaf}` | `npm uninstall branch` | `leaf` stays | **silent, exit 0**: `leaf` goes too |
| `dependencies: {mime}`, `peerDependencies: {leaf}`, npm's lock | `npm uninstall <a name not there>` | `leaf` stays | **silent, exit 0**: `leaf` goes |

A peer marked optional in `peerDependenciesMeta` is not installed by npm either: rifty is right there.

Dedup: `npm-11-peer-placement-authority` is the peers of dependencies; `named-install-peer-section` is
which section `npm install <pkg>` writes.

## Next

Required peers of package.json join the root edges, and the lock's root records the section. Rows: the
table above, plus a package that is only a peer and is then uninstalled. They are written and red:
the PR that takes this item carries them in `tests/integration/npm-uninstall.parity.test.ts`.
