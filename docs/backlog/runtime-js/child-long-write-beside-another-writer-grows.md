---
area: runtime-js
status: draft
title: "A child's `writeFileSync` over 256 KiB makes the file too long when another realm writes it meanwhile"
created: 2026-12-27
why: "The file ends longer than any writer wrote it, and stays so; Node never leaves that. Two tools of one project that write the same bundle or cache can leave it broken."
user_story: "As a developer, I want two processes that rewrite one large file to leave it one of the two, but today it can end with a tail that belongs to neither."
sources: [docs/public/compat/fs.md, docs/adr/distribution/0418-no-coi-project-files-and-invocation-commands.md]
code: [packages/runtime-js/src/ipc/sync-rpc-fs.ts]
---

## Context

Two processes write 300 000 bytes to one file with `writeFileSync` for 4 s, each asks its size after
each write (2026-12-27, no-COI SDK, memory storage; the other writer may be the page as well, which
writes files beside a command since ADR-0418's correction of that date):

| | sizes seen |
|---|---|
| Node 24.16.0 | 300000 (5727), 0 (183: the other has just truncated it) |
| rifty, first process | 300000 (871) |
| rifty, second process | 300000 (108), **337856 (86)** |

337856 = 300000 + 37856, the length after the first 256 KiB. `writeFileSync` in `sync-rpc-fs.ts`
sends pieces (ADR-0576): the first creates or truncates, each later one appends. Another realm's
whole write between them moves the end, and the last piece lands after it. Node writes at its fd's
position, so the length is never more than the longest write.

A write up to 256 KiB is one exchange and is not affected; nor is a file only one process writes.
`writeFileRangeSync` already sends each piece at its position. Not looked at: whether the later
pieces of `writeFileSync` can go the same way, and what the mode and a file removed meanwhile need.
