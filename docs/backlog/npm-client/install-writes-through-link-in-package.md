---
area: npm-client
status: draft
title: "npm install writes through a link inside a package, into the user's own file"
created: 2026-12-25
why: a package's file the user replaced by a link to a file of their own is written through, so the install puts the archive's text over the user's source
user_story: As a developer who links a package's file to my fixed copy (`ln -sf ../../src/a.js node_modules/ms/index.js`), I want `npm install` to leave my copy alone, but today it holds the package's text afterwards
sources: [https://github.com/rifty-labs/rifty/pull/1535]
code: [packages/npm-client/src/linker.ts]
---

## Context

- `linkInstallPackageFiles` writes each file with `vfs.writeFile`, which follows a final link.
- Probe, `install()` over a Memory VFS: `ms@2.0.0` installed, `node_modules/ms/index.js` replaced by a link to
  `../../src/a.js` (`mine`), installed again without scripts: `src/a.js` holds ms's text.
- Node 24.16.0, npm 11.21.3, the same steps with `node_modules/.package-lock.json` removed: "up to date", the link and
  `mine` stay. With `npm install ms@2.1.0`: `mine` stays, `index.js` is a plain file.
- Found in the review of #1535; `main` 51ad5fc96 has the same line.

## Question

Replace the entry (remove a link before the write, as for commands in `.bin`), or a package's directory as a whole, as npm?
