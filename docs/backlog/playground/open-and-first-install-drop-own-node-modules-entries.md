---
area: playground
status: draft
title: Opening a project with a changed package.json, or the first npm install after it, removes the user's own entries of node_modules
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
| package.json edited, first `npm install` in the terminal | gone |
| no dependencies left, `npm install` | gone |

`prepareInstall`, `prepareEmptyInstall` and the open mark the tree in `staleTrees`; `beforeLink`
deletes it. ADR-0635 counts `node_modules` as the Workbench's own. When it was written an install
only wrote over the old tree, so replacing it was the way to a clean one; `removeReplacedPackages`
now cleans it from what is on disk.

## Question

Does the whole replacement stay where the tree is the same project's?
- (a) It stays, declared.
- (b) Only a tree of another project is replaced; the rest goes through npm-client's cleanup.
  Open: files changed or torn inside an unchanged package, which the replacement removes and the
  cleanup keeps (as npm does); who owns a shared command (ADR-0633).
