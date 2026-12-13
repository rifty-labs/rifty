---
area: shell
status: draft
title: rifty git applies rules from a .gitignore that is a symbolic link; Git does not
created: 2026-12-10
why: git status in rifty differs from Git ≥ 2.32 when a `.gitignore` is a link — files Git lists as untracked are hidden.
sources: [PR #761 cross-review 2026-12-10, /home/user/rifty-npm-pnpm-research/owner-reaction-runs/probe-gitignore-link/, Git 2.32.0 RelNotes]
code: [packages/git/src/git.ts, packages/git/src/fs-adapter.ts]
---

## Context

Git ≥ 2.32 ignores in-worktree `.gitignore`, `.gitattributes` and `.mailmap` that are symbolic links
(RelNotes 2.32.0; `man gitignore`: "does not follow symbolic links … in the working tree"). Oracle,
git 2.43.0, Linux:

```
$ printf 'x\n' > /tmp/target; git init -q r; cd r; ln -s /tmp/target .gitignore; touch x y; git status --porcelain
warning: unable to access '.gitignore': Too many levels of symbolic links
?? .gitignore
?? x
?? y
```

rifty (`probe-gitignore-link/gi-probe.mts`: `makeGit` over `linkView(MemoryFsSync)`, as the owner mirror;
`rifty-fc28c4fad.txt`): `status()` → `[[".gitignore","020"],["y","020"]]` — `x` hidden. isomorphic-git's
ignore manager reads `.gitignore` with `readFile`, which `worktreeLinksAsLeaves` passes through unchanged;
the namespace link view (ADR-0596) resolves the link.

Compat: `docs/public/compat/git.md` row "`.gitignore` honored" ⚠️ (this item).

ADR-0599 SCM reach now treats linked ignore files as indirect metadata. Automatic and
explicit answers agree with isomorphic-git, including after an external target edit.

`.gitattributes` is not applied at all (compat ❌, `vfs/git-vfs-fidelity-exec-symlink-attributes.md`);
`.mailmap` is unsupported — no link gap for either. Nearest item:
`vfs/git-vfs-fidelity-exec-symlink-attributes.md` (git fidelity over links, same adapter); kept apart as
an ignore-rules gap.

## Challenge

challenge: none yet — factual capture.
