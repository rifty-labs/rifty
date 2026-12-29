---
area: shell
status: draft
title: Git apply writes and deletes through a link in the place of a directory
created: 2026-12-24
why: A patch changes or deletes files the repository does not track.
sources: [Git 2.53.0 on Linux, "#1473"]
code: [packages/shell/src/commands/git.ts, packages/git/src/worktree-entry.ts]
---

## Context

`restore`, `checkout`, `reset`, `stash`, `revert` go through `placeEntry` / `removeFile`, which do not
follow a link above the path. Two commands do not.

`git apply`, with committed `d/e` and a patch `p` of it (an edit, a deletion):

```sh
rm -r d; mkdir o; echo 'd/e base' > o/e; ln -s o d; git apply p
```

- git: 1, `error: affected file 'd/e' is beyond a symbolic link` (a deletion: `error: reading from 'd/e' beyond a symbolic link`). `o/e` stays.
- rifty: 0. `o/e` is rewritten or deleted.

`git apply`, the file itself a link (the same with an empty file):

| patch | worktree | git: 1, nothing written | rifty: 0 |
| --- | --- | --- | --- |
| new `f` | `f` a link to a missing `t` | `error: f: already exists in working directory` | writes `t` |
| deletes `f` | `f` a link to `t` of the same text | `error: f: wrong type` | deletes the link |
| edits `f` | `f` a link to `t` of the same text | `error: patch failed: f:1`, `error: f: patch does not apply` | rewrites `t` |

`git rm -f a s/m`, with a submodule `s/m`, `a` edited, `s` a link to `o`, `o/m` not empty:

- git: 128, `error: expected 's' in submodule path 's/m' not to be a symbolic link`. `a` stays. With an empty `o/m` it removes both.
- rifty: 0. `a` and both index entries are gone; `o/m` stays.

`git rm a d/e`, where another process puts a link in the place of `d` after the checks and before `d/e` goes:
rifty deletes the file behind the link. Not measured beside git; found by reading `unlinkTracked` in `_git-rm.ts`.

## Acceptance

- [ ] Rows beside the host's git for each patch and the `rm`: exit code, message, files, index.
- [ ] `apply` refuses before its first write, also when an earlier file of the patch is clean.
