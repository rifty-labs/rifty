---
area: perf
status: draft
title: "`git add .` takes 15-20 s for 1200 files: the index is read and rewritten for each file"
created: 2026-12-24
why: the first `git add .` of an ordinary project hangs the terminal; git needs 0.06 s
user_story: As a developer with a project of a thousand files, I want `git add .` to finish at once, but today it takes a quarter of a minute and grows with the square of the file count
sources: ["PR #1210 review", docs/backlog/shell/git-verbs-tools-call.md]
code: [packages/git/src/add.ts, packages/shell/src/commands/git.ts]
---

## Context

Terminal of the COI Workbench (Chromium, `hidden-empty`, ephemeral), new files of about 0.7 KB in 40
directories, `git add .`, one run each, shared host at load 60-77. git 2.53.0 on the same host: 0.06 s.

| Files | `main` b52d3b938 | PR #1210 |
|---|---|---|
| 300 | 3.1 s | 2.0 s (under the profiler) |
| 1200 | 21.3 s | 20.0 s; 15.1 s under the profiler |

Not from #1210: the path is the same on both, the spread is the host's load.

Owner worker's CPU profile, 1200 files, 14.0 s busy, exclusive:

| Work | s |
|---|---|
| index: serialize 6.2, parse 2.1, sort 0.7 | 9.0 |
| garbage collection | 1.4 |
| deflate of the objects | 0.7 |
| reads of files and of the index | 0.6 |
| sha1 (its asynchronous part is idle time, 1.1 s in all) | 0.2 |
| object wrap and write | 0.1 |
| the rest | 1.9 |

At 300 files the index is 0.7 s of 1.8 s, so it is the index that grows with the square. Counted over
Memory VFS in Node: 1200 writes of `.git/index`, 57.7 MB in all, and 1202 reads.

Cause: `stageStatusEntries` (`git.ts`) calls `add` per file, `addPath` starts each with an empty
`cache`, lists the index, and isomorphic-git writes the whole index at the end of every `add`.
isomorphic-git's `add` takes an array of paths and then holds one index; not tried here.
