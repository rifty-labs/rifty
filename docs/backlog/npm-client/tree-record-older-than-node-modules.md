---
area: npm-client
status: draft
title: "`npm install` without a lock starts from the installed versions, as npm does, for a dist-tag too"
created: 2026-12-24
why: the install stamp is written into `node_modules` after npm's tree record, so Arborist finds the record out of date and reads the disk, where nothing says a package came from the registry
user_story: As a developer who deleted package-lock.json, I want `npm install` to keep the installed version of a `latest` dependency as npm does, but today it moves to the newest
sources: [PR #1410]
code: [packages/workbench/src/glue/install-stamp.ts, packages/npm-client/src/installed-tree-record.ts]
---

## Context

Measured beside npm 11.21.3: `npm install` of `ms` `2.0.0`, then `"ms": "latest"`, `package-lock.json`
deleted, `npm install`. npm keeps 2.0.0 and writes a lock without `resolved`; rifty installs 2.1.3. A
range over the installed version keeps it in both, and so does a tag while the lock is there. Before npm's
Arborist (PR #1410) a deleted lock meant the newest versions for ranges too.

The stamp goes through a temporary file and a rename: `node_modules` is then newer than
`node_modules/.package-lock.json`, and Arborist's `loadActual` takes a record only when nothing below is.

## Next

The record is the last thing written into `node_modules`, or the stamp lives outside it (with
`install-record-visible-in-node-modules`). Red first: the four steps above in
`tests/integration/npm-placement.parity.test.ts`'s shape, through the shell command.

## Beside it (#1410 review, 2026-12-24)

- Without a lock, a record edited by hand so that a package's `name` is not text (`"name": 42`) fails
  the install with a `TypeError`; npm 11.21.3 installs. Other damage makes it no record.
- Another project's tree at this root, an open that fails, then a reload of the page: whose the tree is
  was only in memory, so the next open without a lock keeps its versions that are in range.
- The same after `npm install <name>`, `npm uninstall` or `npm ci` that fails over another project's tree
  in the page that opened this one without its packages: only a bare `npm install` remembers whose the
  tree is. Seen on #1410's own head too; a row: `owner-package-restore-failure.fault.test.ts`, "a failed
  open does not take another project's tree", with such a command in place of the open.
