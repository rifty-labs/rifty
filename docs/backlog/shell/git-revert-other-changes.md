---
area: shell
status: draft
title: Git revert misses mode, type and submodule changes
created: 2026-12-24
why: A revert exits 0 with a commit git would not make, or over a change git keeps.
sources: [Git 2.53.0 on Linux, "#1473"]
code: [packages/shell/src/commands/git.ts, packages/shell/src/commands/_git-tree-entry.ts, packages/git/src/git.ts, packages/git/src/status.ts]
---

## Context

The same on main (`f54326db1`) and in #1473. Each ends in exit 0.

- One commit edits `a` and does `chmod +x b`, `git revert HEAD`: git puts `b` back to `100644`, rifty leaves
  `100755`. The same where a file becomes a link of the same bytes. The diff compares oids alone.
- `z` holds `other`; the next commit makes it a link to `mine`; then the link is replaced by a file with the
  content `mine`. `git revert HEAD`: git exits 128 (`Your local changes … would be overwritten by merge: z`),
  rifty writes `other` over it. The status compares oids alone.
- A submodule `s`, then a commit that adds `z`, then `git update-index --cacheinfo 160000,<other>,s`.
  `git revert HEAD`: git exits 128 (`your local changes would be overwritten by revert`), rifty puts the
  staged `s` into the new commit. The status leaves submodules out.

`changesSubmodule` already walks the two trees: a list of changed paths by mode and oid from it would do for the first.
An edit of the mode alone on the disk: `vfs/git-vfs-fidelity-exec-symlink-attributes`.

## Acceptance

- [ ] A row beside the host's git for each: exit code, files, index, the commit's tree.
