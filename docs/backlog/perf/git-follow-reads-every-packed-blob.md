---
area: perf
status: draft
title: git log --follow unpacks every file of the repository to find where one came from
created: 2026-12-28
why: "`changeset version` asks once per changeset; after a clone of 3,000 files 20 of them take 52 s, in git 5-11 ms each"
sources: [https://github.com/rifty-labs/rifty/pull/1957]
code: [packages/git/src/staged-names.ts]
---

## Context

- `git log --diff-filter=AC --follow --max-count=1 -- <changeset>` ends at the commit that added the file. No file left
  there, so `sourceOf` compares it with every one that stayed, as git does. An exact match needs no reading.
- Measured in Node on MemoryFS, 3,000 files of 100 lines (2026-12-28, shared machine):

  | Objects | One command | 20 at once | Peak RSS of 20 |
  |---|---|---|---|
  | in a pack, as after `clone` | 2.6-3.1 s | 52 s | 504 MB |
  | loose | 0.4 s | 3.4 s | 368 MB |

- The profile is zlib and `applyDelta` of isomorphic-git: a blob is unpacked whole before its size is known. A pack
  entry gives the size of an undeltified object in its header, of a delta in the first bytes of its data. Files more
  than twice as big or small as the target could be passed over by that; a changeset is far smaller than most sources.
- Commands started together share nothing they have read.
