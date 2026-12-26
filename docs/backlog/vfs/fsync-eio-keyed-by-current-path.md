---
area: vfs
status: draft
title: An fsync's EIO is looked up by the fd's current path, not by the file it holds
created: 2026-12-26
why: the EIO a program reads at fsync is its only signal that a save failed; keyed by path, it can miss the fd's own failed save or report another file's
epic: fault-honest-opfs-persistence
sources: [docs/adr/vfs/0682-a-sync-request-joins-the-replica-s-spaced-batch.md, docs/adr/vfs/0576-fssync-positional-read-and-write-by-range.md]
code: [packages/vfs/src/opfs-sync.ts, packages/vfs/src/open-file/opfs.ts, packages/vfs/src/opfs-persist-ledger.ts]
---

## Context

Code read (not reproduced; #1611 review, 2026-12-26, on main too). `OpfsFsSync.syncFile(path)` decides
`EIO` with a path predicate over the persist-failure ledger: the path, an ancestor, or `/`
(`opfs-sync.ts`, `at`). The ledger is keyed by logical path. The OPFS open file asks with the fd's
current path (`open-file/opfs.ts`); an fd whose file left its path answers `undefined` without asking.
So:

- a file renamed after its save failed: the ledger entry stays under the old path (or is healed by a
  later save there), and the fd's fsync asks under the new one;
- a directory fd: the predicate never matches a failed path below it.

Unverified oracle claim (no artifact here): Linux keeps write-back errors per inode (`errseq_t`) and
reports them to each fd of that file at its next `fsync`, whatever its path.

## Question

Which failures does an fd's `fsync` report on persisted OPFS — the file's (by identity), the path's,
or a directory's subtree — and what does Node v24.16.0 on Linux show for the rename and directory
cases (artifact first)?
