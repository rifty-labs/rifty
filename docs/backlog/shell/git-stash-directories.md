---
area: shell
status: draft
title: Git stash leaves empty parents and refuses ignored directory replacements
created: 2026-12-17
why: A directory left by push can block creating a file, and pop can stop where Git replaces ignored children.
sources: [Git 2.43.0 on Linux, Node 24.16.0, docs/public/compat/git.md]
code: [packages/git/src/git.ts, packages/git/src/git-stash.ts, packages/git/src/worktree-entry.ts]
---

## Context

In a fresh repository with author identity, commit a seed file. Run each
case separately. Repeat with `makeGit` over `vfsToGitFs(linkView(new
MemoryFsSync()))`, setting user.name and user.email. Use `g.add` on the
leaf and `g.stash('push')` / `g.stash('pop')`.

- `mkdir d && ln -s ../seed d/new && git add d/new && git stash push`.
  Git removes d. Rifty leaves an empty d. Same with a regular file.
- `mkdir src && printf staged > src/new && chmod +x src/new && git add src/new && git stash push`.
  Then `printf 'src/new/\n' > .gitignore && mkdir -p src/new && printf precious > src/new/item && git stash pop`.
  Git removes the ignored child and restores the executable. Rifty keeps
  the child and stash, refusing with ENOTEMPTY on 1eb6d5a58 and an untracked
  directory diagnostic on 0f9acf1b5.

Git 2.43.0 and 2.56.1 also replace an empty nested directory at the
destination, or an ignored file blocking an added path (rule `sub`,
force-add `sub/new`, push, create file `sub`, pop). On cf674b2a0 both
stop before writes. With a tracked sibling `sub/other` and no ignore
rule, replacing the whole directory with a file makes Git report an
untracked obstruction and Rifty report a tracked change.

The first two differences predate #896. Replacing a directory would discard local
data. The related checkout case is in `shell/git-checkout-replacement-directory`.
