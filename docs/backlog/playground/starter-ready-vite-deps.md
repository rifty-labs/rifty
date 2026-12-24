---
area: playground
status: draft
title: A starter could ship Vite's optimized dependencies ready
created: 2026-12-24
why: Vite 8 optimizes dependencies on the first `vite dev` of every new project, and the user waits for it before the first page
sources: [vite 8 `node_modules/.vite/deps/_metadata.json`, `docs/adr/` on starter snapshots, PR #1207]
code: [apps/playground/public/snapshots]
---

## Context

Checked in Node 24.16.0 with Vite 8: a project that comes with a ready `node_modules/.vite/deps` starts with
`Hash is consistent. Skipping. Use --force to override.` when the project's path, the config and the lockfile are the
ones it was made with, also for a starter without dependencies. In another directory Vite optimizes again.

## Question

Is a starter snapshot that carries `.vite/deps` worth its bytes? Open: its size per starter, the time it saves in the
browser, who rebuilds it when the starter's versions change, what a renamed project costs (a second optimization, as in Node).
