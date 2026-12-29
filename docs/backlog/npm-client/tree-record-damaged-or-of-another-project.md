---
area: npm-client
status: draft
title: "`npm install` without a lock takes a damaged tree record as npm does, and never another project's"
created: 2026-12-27
why: a record with a name that is not text fails the install where npm installs; whose the tree is at a root is known only in memory
user_story: As a developer who deleted package-lock.json, I want `npm install` to read what node_modules is as npm does, but today one damaged field stops it
sources: [PR #1410]
code: [packages/npm-client/src/installed-tree-record.ts, packages/workbench/src/workers/owner-package-state.ts]
---

## Context

#1410 review, 2026-12-24; the first measured again beside npm 11.21.3, 2026-12-27.

- A record edited by hand so that a package's `name` is not text (`"name": 42`) fails the install with a
  `TypeError`; npm installs. Other damage makes it no record.
- Another project's tree at this root, an open that fails, then a reload of the page: whose the tree is
  was only in memory, so the next open without a lock keeps its versions that are in range.
- A package of your own in `node_modules` (the TypeScript starter puts `@rifty/example-types` there) makes the
  record invalid each time: npm's first install removes it, rifty's keeps it (compat: "`npm install` over an
  existing `node_modules`"). Without a lock a `latest` dependency then moves to the newest.
- `package-lock.json` deleted and `dependencies` emptied (2026-12-29): npm's new lock still names every package
  of `node_modules`, rifty's none; on disk both keep them.

## Next

Red first, for each: the damaged record in `tests/integration/npm-tree-record.parity.test.ts`; the reload
in the owner's package state tests.
