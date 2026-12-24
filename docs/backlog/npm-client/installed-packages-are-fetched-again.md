---
area: npm-client
status: draft
title: npm install and npm uninstall fetch packages that are already installed
created: 2026-12-24
why: npm fetches nothing for what node_modules already has; rifty fetches every package of the tree its tarball cache lacks, so a change of one package fails when the registry does not answer for another
user_story: As a developer with an installed project and a registry that fails for one package, I want `npm install <pkg>` and `npm uninstall <pkg>` to work from node_modules as npm does, but today they are refused
sources: [PR #1087, its merge look]
code:
  - packages/npm-client/src/installer-walk.ts
  - packages/npm-client/src/installed-tree-cleanup.ts
---

## Context

A template project comes with `node_modules` and no tarballs, so the first change fetches the whole tree.
A tarball that does not come:

- required package: the command fails, nothing changes on disk;
- optional package, and the install would take an installed copy of it off the disk, or of what that copy
  needs: the same, `EINSTALLEDNOTFETCHED` (`tests/integration/npm-uninstall.parity.test.ts`, "refused,
  nothing changes"). Any copy, by name: what would go is compared with what is there, not guessed;
- the same where a dist-tag asks for it (`dist-tag-dependency-spec-replay`), with the registry up too;
- nothing of it would go (bare `npm install` over a lock that fits): it stays with its commands, as in npm.

npm keeps the installed copy in most of them. rifty is stricter where npm loses it too: a package that has
to move (`npm install leaf@2` beside a package with an optional `leaf@1`), and package.json with the
lock of another checkout over the old `node_modules`.

Also refused, though the copy would go in any case:

- another version of the package leaves with the package being removed, and the one that stays is not fetched;
- a native package rifty skips, when the registry does not even answer about it: its kind is not known;
- a package kept only by an optional peer.

Of two packages with one command, when the holder is not fetched and stays on disk, a bare `npm install` can
give the command to the other.

## Next

Take an installed package from `node_modules`, required ones too. Its files are the user's to edit, and
shims and substitutions change them, so the lock and the cache need another proof than the tarball's
integrity. A version for optional packages alone was written and dropped in PR #1087 for that reason.
First see whether #1410 (npm's own Arborist) closes it.
