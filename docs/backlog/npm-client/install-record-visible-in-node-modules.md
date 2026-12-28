---
area: npm-client
status: draft
title: "A program that moves the entries of `node_modules` moves them all, as over npm's tree"
created: 2026-12-24
why: rifty keeps its install record in `node_modules/.rifty-install-stamp.json`; a program sees it, and gets EPERM when it renames or copies it
user_story: As a developer whose tool moves an installed tree (napi-postinstall does), I want no error for a file my tool did not make, but today it prints "Failed to move"
sources: [docs/adr/distribution/0650-rifty-npm-first-the-original-npm-answers-the-rest.md]
code: [packages/workbench/src/glue/install-stamp.ts, packages/workbench/src/workers/install-claim-fs.ts]
---

## Context

`npm install unrs-resolver@1.13.0`: its `napi-postinstall` starts `npm install --prefix <temporary
directory>` and moves every entry of the `node_modules` made there. npm leaves
`node_modules/.package-lock.json`; rifty leaves its record. `rename` and `copyFile` of it throw EPERM
(the guard keeps a program from writing a record), the tool prints "Failed to move" and goes on: the
binding is in place, `require('unrs-resolver')` works.

Removal is no longer part of it: `unlink`/`rm` of the record, or of a tree holding it, revokes the
claim and succeeds as on Node (ADR-0261 correction 2026-12-28). Left: the record is seen, and it
cannot be moved or copied.

A project without packages gets a `node_modules` with the record and `.package-lock.json`; npm 11.21.3
makes none.

Closed (2026-12-28, PR 1866): `chmod` of the record, so `chmod -R u+w .` works after an install. It
changes no byte of the record and keeps the install trusted. Write, rename, copy and utimes stay EPERM;
removal revokes the claim (above).

## Next

Either the record lives outside the tree, or a program does not see it. The guard's reason stays: a
program must not be able to make a tree look installed. Acceptance: `readdir`, `rename` and `cp` of
`node_modules` by a program, compared with Node over npm's tree.
