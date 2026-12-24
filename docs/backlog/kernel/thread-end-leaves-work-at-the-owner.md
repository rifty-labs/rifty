---
area: kernel
status: draft
title: What a `worker_threads` thread asked of the owner is not ended with it as in Node
created: 2026-12-24
why: A thread that ends by itself keeps its SQLite lock while its creator waits for it; after `await terminate()` a command the thread ran with `execSync` still holds its locks and has not written its files
sources: [PR 1240 review 2026-12-24, PR 1441 review 2026-12-24, docs/adr/kernel/0647-a-worker-threads-worker-is-created-and-served-by-the-realm-that-serves-its-creator-s-ring.md]
code: [packages/kernel/src/hosted-worker.ts, packages/runtime-js/src/ipc/handlers.ts]
---

## Context

Chromium Workbench, 2026-12-24. All the same on main cd4ed49af and with ADR-0647.

| Program | Node 24.16.0 | rifty |
|---|---|---|
| The thread holds `BEGIN IMMEDIATE`; the creator posts "end", then at once `BEGIN IMMEDIATE` with `timeout: 2200`; the thread exits, throws or drains | the creator gets the lock in time | `database is locked` after the timeout; free at `'exit'` |
| The thread runs `execSync('node child.js')`, the child holds a lock and writes a file after 1.1 s; the creator `await`s `terminate()` | the command has ended: file written, lock free | lock held, no file; both right 1.6 s later |
| A thread of a `spawn` child runs `spawnSync` of a program that writes a file after 0.9 s; the child calls `process.exit(4)` meanwhile (PR 1441 review; base `23fd853c4` alike) | `'close'` comes after the file | `'close'` at once; the program ends with the child, no file |

First: the owner frees a thread's locks when the creator reads the thread's end, and the creator is in
SQLite's busy wait. Second: detaching a thread's ring drops the reply, not the admitted command.

## Question

Should the owner free a thread's own locks at the thread's own notice of its end? What does `terminate()` do with an admitted `execSync` (Node waits for it)? The same for `process.exit()` of its process.
