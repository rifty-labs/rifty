---
area: npm-client
status: draft
title: Projects locked by yarn, by npm-shrinkwrap.json or by a v1 package-lock.json
created: 2026-12-24
why: npm reads all three; rifty passes the first two by and refuses the last, so such a project gets other versions or no install
user_story: As a developer opening a project with a yarn.lock or an old package-lock.json, I want `npm install` to keep its versions, but today rifty resolves anew or stops
sources: [ADR-0665]
code: [packages/npm-client/src/ideal-tree.ts, packages/npm-client/src/installer-lockfile-reader.ts]
---

## Context

npm 11.21.3's Arborist, bundled since ADR-0665, reads each of them itself:

- `npm-shrinkwrap.json` stands for `package-lock.json` and is the file written back;
- `yarn.lock` gives the versions when there is no npm lock, and is kept up to date;
- lock v1 is read, with a metadata request for each package, and written as v3.

rifty hides the first two from it (`createNpm`, the marker is there) and refuses the last:
`NotImplementedError('npm-client.lockfile.v1')`. Every other reader of the project's lock
(restore on open, snapshots, `npm uninstall`, Eddy) knows `package-lock.json` v2 and v3 (Eddy: v3) alone. A v2
without `packages` npm reads by its `dependencies`, as v1; rifty refuses it (`…v2`).
Measured beside npm 11.21.3, 2026-12-29: with conflict markers npm merges a lock and keeps its version, rifty
resolves anew and writes v3; `lockfile-version` in `.npmrc` changes nothing in rifty.

The `dependencies` of a v2 lock, for npm 6 and older, differs from npm's (`packages` does not) where:

- a package with bundled ones and an optional one the registry has not are both there: `{"optional": true}` of the
  latter is lost, the tree is read anew from the lock (`finished`);
- `npm install <name>` changes what an override's `$name` stands for: `requires` has the version until the next
  `npm install`, npm's has the saved range;
- nested `overrides`, 3 of 524 random commands: `requires`.

## Next

The three files against real npm: fresh install, `npm install <name>`, `npm uninstall`, reopening.
