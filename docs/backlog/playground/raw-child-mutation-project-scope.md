---
area: playground
status: draft
title: Restrict raw child mutations to the active project and its writable guest areas
created: 2026-12-17
why: An owner write admitted for the current project can change private files belonging to a closed project.
sources: [ADR-0531, docs/public/trust-model.md]
code: [packages/workbench/src/workers/workbench-owner-child-vfs.ts, packages/workbench/src/workers/workbench-project-vfs.ts, packages/workbench/src/glue/owner-sync-runtime-handlers.test.ts]
---

## Context

`createWorkbenchOwnerChildVfsMutationGuard` checks the active session and
classifies its private writes. Other paths reach `mutationGuard` without
checking ownership. The page commit path checks containment separately.
No ordinary guest filesystem operation reaching the foreign path was found.
This is an internal owner contract in the cooperative browser trust model.

## Two-project regression

Node 24.16.0, real memory VFS, main `fe4c5439d` and `140c49dd6`.
Use the setup in `workbench-project-vfs.test.ts` with one shared owner
authority and a new package state and project VFS per session.

1. Open and publish A at `/.rifty/workbench/v2/projects/a/tree`. Seed
   `a/guest/twins/test/probe` beside its tree with `before` through the owner.
   Close A. Open and publish B under the same projects directory.
2. Both guest views report the physical fixture path absent. With B active,
   pass a write intent for the fixture to the raw child mutation guard.
   Its apply callback writes `after` to the fixture through the owner.
3. Expected refusal before apply and A still reading `before`. Both revisions
   admitted the write and A's owner bytes read `after`. The directory name
   is ordinary fixture data on main. The issue predates twin delivery.

At the next Workbench child write boundary change, cover single-path writes,
rename source and destination, copy destination and destructive ancestors.
Keep active tree, temporary, home and virtual-directory backing writes working.
