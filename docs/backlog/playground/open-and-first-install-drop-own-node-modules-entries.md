---
area: playground
status: draft
title: Opening a project with a changed package.json, or the first npm install over a tree without npm's record, removes the user's own entries of node_modules
created: 2026-12-24
why: The Workbench replaces the whole `node_modules` there (ADR-0635), so `.keep`, `.cache` and a file the user put in it go; npm keeps dot entries, and npm-client keeps every top-level entry it did not install
sources: [ADR-0635, docs/public/compat/package-tooling.md, packages/npm-client/src/installed-tree-cleanup.ts]
code: [packages/workbench/src/workers/owner-package-state.ts]
---

## Context

Found reviewing PR #1085 (2026-12-24). Probe over `savedProject()` of
`owner-package-restore-failure.fault.test.ts` (kleur installed), with `node_modules/.keep` and
`node_modules/mine.txt` added:

| Step | Both files |
|---|---|
| open, nothing changed | stay |
| `npm install ms` in the terminal, then `npm install` after an edit of package.json | stay |
| package.json edited, open | gone |
| package.json edited, first `npm install` in the terminal | stay if storage has npm's record of the whole tree (ADR-0649), else gone |
| no dependencies left, `npm install` | gone |

`prepareInstall`, `prepareEmptyInstall` and the open mark the tree in `staleTrees`; `beforeLink`
deletes it. By the code also: an install that storage did not keep counts as a changed one, and after
an open that failed any `npm install`, with a name too, replaces the tree.

ADR-0635 counts `node_modules` as the Workbench's own. An install then only wrote over the old tree;
`removeReplacedPackages` now cleans it from what is on disk, so the replacement may no longer be
needed (this item's inference, not the ADR's).

## Question

When the Workbench opens or reinstalls the same project, does it keep replacing the whole directory?
- (a) Yes, declared.
- (b) Only a tree another project left in the same root (its install record names another slug) is
  replaced; the rest, an install storage did not keep included, goes through npm-client's cleanup.
  Open: files added inside an unchanged package, which the replacement removes and the cleanup keeps
  (as npm does; files of the tarball are written anew either way); who owns a shared command
  (ADR-0633).
