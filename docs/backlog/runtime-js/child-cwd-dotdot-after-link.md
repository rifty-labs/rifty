---
area: runtime-js
status: draft
title: "A child's `cwd` with `..` after a link is the physical directory"
created: 2026-12-23
why: "`spawn('git', args, { cwd: 'link/..' })` runs in the link's parent, not its target's: git writes to another repository with status 0"
sources: [docs/adr/runtime-js/0595-child-process-commands-run-by-the-host-s-executor.md]
code: [packages/runtime-js/src/internal/node-entry-path.ts]
---

## Context

Found in the PR #1210 review. `buildChildExecutionPlan` normalizes `cwd` as text before anything walks
it, for every kind of child (`node` too). Linux's `chdir` follows the link first.
`cwd: 'absent/..'` and `'file/..'` start the child too, where Node reports `ENOENT` and `ENOTDIR`
(PR #1226 review; `spawnSync` as `spawn`).
