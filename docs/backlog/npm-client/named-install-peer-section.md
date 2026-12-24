---
area: npm-client
status: draft
title: "`npm install <pkg>` ignores the project's own `peerDependencies`"
created: 2026-12-23
why: npm updates a package in the section that already names it, `peerDependencies` included, inside its range; rifty looks at the other three sections only and adds a second entry
user_story: As a library author with `react` in `peerDependencies`, I want `npm install react` to install a version inside that range and leave my manifest's sections alone, but today rifty also writes it to `dependencies`
sources: [PR #1166 review 2026-12-23, ADR-0633]
code: [packages/workbench/src/glue/npm-shell-command.ts]
---

## Context

npm 11.21.3, `peerDependencies: {"pkg": "^1.0.0"}`, registry 1.0.0, 1.1.0 and `latest` 2.0.0,
`npm install pkg`: npm installs 1.1.0 and saves the peer entry alone, `^1.1.0`. rifty installs 2.0.0, adds
`dependencies.pkg: "^2.0.0"` and leaves the peer range the tree does not meet. A deprecated `latest`
inside the peer range does the same downwards: npm takes it, rifty an older release.

## Next

Read `peerDependencies` where `executeNpmInstallOperation` picks the section and the present range. Rows:
the four sections against real npm, `-D` with a peer entry included. Installing peers of dependencies is
`npm-11-peer-placement-authority`.
