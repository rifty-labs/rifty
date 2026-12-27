---
area: npm-client
status: draft
title: npm install and npm uninstall fetch packages that are already installed
created: 2026-12-24
why: npm fetches nothing for what node_modules already has; rifty fetches every package of the tree its tarball cache lacks, so a change of one package depends on the registry answering for the others
user_story: As a developer with an installed project and a registry that fails for one package, I want `npm install <pkg>` and `npm uninstall <pkg>` to work from node_modules as npm does, but today they are refused
sources: [PR #1087, its merge look, PR #1410]
code:
  - packages/npm-client/src/install-packages.ts
  - packages/npm-client/src/installed-tree-cleanup.ts
---

## Context

A template project comes with `node_modules` and no tarballs, so the first change fetches the whole tree.
A tarball that does not come:

- optional package installed at its place: it stays, as in npm (rows "not fetched" of
  `tests/integration/npm-uninstall.parity.test.ts`);
- required package: the command fails, nothing changes on disk. npm asks for nothing and goes on.

- optional package whose files were edited by hand. Rifty calls it installed when its package.json has the
  name and version (`isInstalled`, `project-tree.ts`); npm compares with the tree Arborist reads from disk,
  its record and commands included. Measured beside npm 11.21.3 (review of PR #1410), `opt` with a command
  and one dependency, `index.js` edited, tarball gone, `npm install`:

  | also changed | npm | rifty |
  |---|---|---|
  | package.json cut short | stays, edit kept | removed with the edit |
  | another `name` in package.json | stays, edit kept | removed with the edit |
  | `.bin/opt` removed | removed | stays, command made again |
  | the command's file removed | removed | stays, no command |

Without a lock, and with a tree record that is out of date, the registry is also asked for the metadata of
each installed package: npm writes a lock without `resolved` and `integrity` there.

## Next

Neither fetch nor write a package that `node_modules/.package-lock.json` says is there. Its files are the
user's to edit, and shims and substitutions change them, so the record is the proof, not the tarball's
integrity: Arborist's actual tree (`loadActual`) decides, not package.json; the four rows above are red first. Repeat installs of Nest and Vite, before and after, in the PR.
