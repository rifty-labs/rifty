---
area: shell
status: draft
title: git works where .git is a file, in linked worktrees and submodules
created: 2026-12-24
why: agents work in linked worktrees, projects have submodules; there every git command that needs a repository ends with `git.gitfile`, 128
sources: [packages/shell/tests/git-gitfile.integration.test.ts, git 2.53.0, git 2.56.1]
code: [packages/shell/src/commands/_git-gitfile.ts, packages/shell/src/commands/git.ts, packages/git/src/fs-adapter.ts, packages/shell/src/repository-lock.ts]
---

## Context

Who needs it: an agent in `git worktree add ../task`; a project with submodules; `git init --separate-git-dir`.
rifty makes none of the three itself (`worktree`, `submodule` are missing), they come with files brought in.

What it needs:

- The root search answers two places, the worktree and the git directory. Callers join `root + '/.git'`:
  the write intents (`gitMutationPlan`), the lock (`gitDirOf`), hooks. The facade already follows `gitdir: ` for a
  directory that holds the whole repository (`readGitdir` in `fs-adapter.ts`, `packages/git/tests/ignore-sources.test.ts`).
- A linked worktree has its own `HEAD` and `index`; refs, objects, config and `info/exclude` are in the directory
  `commondir` names. isomorphic-git knows one git directory: a filesystem view that joins the two, or a client for each.
- Two worktrees write one set of refs: one lock, by the common directory. A branch another worktree is on: `branch -d`,
  `switch` refuse it.
- The git directory of a submodule is in the outer repository, that of a worktree may lie outside the project:
  the host must admit writes there.
- A name that leads nowhere: git 2.53 `not a git repository: <path>`, 2.56 `gitfile does not point to a valid
  repository: <file>`; rifty refuses all by name. `git init` takes any directory with a `HEAD` for a repository, and
  the path in a file reached by a link at another depth from the link; git from the file.

In the outer repository, a submodule `lib` with an edited file (probe 2026-12-24, git 2.53):

- `git reset --hard` drops `lib` from the index, status 0: the next commit deletes the submodule. git keeps it.
- `git status --porcelain` and `git diff` do not name `lib`, git says ` M lib`.
- `git stash` is refused as `git.stash.directory-replacement`, git leaves `lib` alone.
- `git reset` and `git reset lib` do to the index what `reset --hard` does; `git mv lib lob` stages the files of `lib`
  as files of the outer repository, git moves the submodule and edits `.gitmodules`.
- `git add .` with an untracked linked worktree `wt` stages its files, git stages `wt` as a commit (160000) and warns;
  `git status` says `?? wt/a`, git `?? wt/`.

The search does not see that a directory is itself a git directory. In `r/.git/modules/lib`, in `r/.git/worktrees/wt`
and in a bare repository inside `r`, `git branch -d merged` deletes the branch of `r`, status 0; git works on the
repository it stands in.
