---
area: net
status: draft
title: "node:sqlite: a refused try for the write lock holds SHARED longer than in Node"
created: 2026-12-24
why: each try is several calls to the owner, so another connection's `COMMIT` without a `timeout` meets the waiter's SHARED lock, and throws `database is locked`, more often than in Node
user_story: As a developer whose two processes share a database file without a `timeout`, I want `COMMIT` to fail as rarely as in Node, but beside a waiting process it fails in 1 of 100 runs
sources: [ADR-0615, "#1518"]
code: [packages/workbench/src/glue/sqlite-owner.ts, packages/net/src/sqlite/file-vfs.ts]
---

## Context

COI Workbench, 2026-12-24, machine load about 50. A refused `BEGIN IMMEDIATE`, whole: median 0.3 ms, p95 1.2–2.2
(Node 24.16.0: 0.005 and 0.007). SHARED is held for a part of it. The answer is Node's; only how often differs: the
program of #1518 threw in 2 of 160 runs, in Node in 0 of 240.

## Next

Count the owner calls of one try; one call that asks for SHARED and RESERVED together may be enough.
