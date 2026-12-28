---
area: vfs
status: draft
title: "git fidelity left after ADR-0596: other tree modes, attributes"
created: 2026-06-23
why: Exec bit and symlinks now reach git (ADR-0596); modes other than 100644/100755/120000 throw, and `.gitattributes` filters are absent
sources: [ADR-0596, ADR-0167, docs/public/compat/git.md, docs/backlog/shell/git-command-isomorphic.md]
code: [packages/git/src/fs-adapter.ts, packages/git/src/worktree-entry.ts, packages/git/src/git.ts, packages/shell/src/commands/git.ts]
---

## Context

Delivered (2026-12-09, ADR-0596): through a namespace `FsSync` view (`vfsToGitFs`, sync
adapter) `add` records owner x → `100755`, a link → `120000` (blob = target); checkout,
`restore`, `reset --hard` write links and the x bit (`worktree-entry.ts`); a worktree link is
a leaf; tree SHA-1s match git 2.43 (`packages/git/tests/modes-links.test.ts`).

Left:

- `git init` and the Playground templates write `core.symlinks=false` although links work.
- A link `l -> a` in the index replaced by a regular file containing `a`, with `core.symlinks=false`:
  Git 2.53 keeps `120000` and sees no change. As in git, `add l` and `add -A` leave it alone. But
  `commit -am x` records `100644` and `stash` makes a stash. With `true`, git reports ` T l` and stages
  the replacement on add, rifty reports nothing and leaves the link in the index.

- `placeEntry`: any other mode →
  `NotImplementedError('git.worktree.mode')`.
- `.gitattributes` (`text`, `eol`, clean/smudge): absent (compat git.md ❌) — apply the subset
  or reject loudly; parity against real git tree SHA for CRLF-normalized files.

## Challenge

challenge: 2026-12-09 — finding capture; no premise critic (README §Challenge)
