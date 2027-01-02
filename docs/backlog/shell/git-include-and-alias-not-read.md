---
area: shell
status: draft
title: "git does not read `alias.*`; some readers pass over files `[include]` names"
created: 2026-12-31
why: a hook's check by an alias passes; `core.ignorecase` or `core.filemode` set only in an included file does not count for the readers that skip includes
sources: ["PR #2171 review", "PR #2151 review", "A32", git 2.53.0]
code: [packages/git/src/ignore-rules.ts, packages/git/src/isomorphic-config.ts, packages/shell/src/commands/git.ts]
---

## Context

Beside git 2.53.0. The files `include.path` and `includeIf.<condition>.path` name (`gitdir:`, `gitdir/i:`,
`onbranch:`, `hasconfig:remote.*.url:`) are read through `repoFiles` (`packages/git/src/config-includes.ts`,
A32): `config`, push, commit, branch, switch and the other verbs. What is left:

**Aliases.** After `git config alias.cur 'symbolic-ref --short HEAD'`, `git cur` prints `main` in git. rifty:
`git: 'cur' is not a git command`, 1; a shell alias (`!echo x`) too. A `pre-push` that takes it with `$(…)`
and no `set -e`:

```sh
b=$(git cur)
if [ "$b" = main ]; then echo "no push from main" >&2; exit 1; fi
```

`git push origin main`: git stops, 1; rifty sends, 0, and the line above is on stderr. The same way out as
for a verb rifty lacks (`shell/git-verbs-tools-call`).

**Readers past `repoFiles`.** Each reads `.git/config` and command settings, without a file `[include]` names:

| reader | setting | where |
|---|---|---|
| ignore rules | `core.ignorecase` (also skips `config.worktree`) | `ignore-rules.ts` `#top` |
| isomorphic-git's status walk and checkout | `core.filemode` | `WorkdirWalker._checkStats`, `analyze`, shown by `isomorphic-config.ts` |
| isomorphic-git's login | `credential.<url>.username` | its `onAuth` path |

`core.filemode = false` only in an included file: rifty's own readers (`tracksFileMode`) take it, isomorphic-git's
compare of an entry does not. `core.ignorecase = true` only there: a case-folded ignore rule does not match.

**The Source Control panel and the terminal can differ.** The panel and the first commit of a starter
(`packages/workbench/src/glue/project-git.ts`) run in the owner's paths, the terminal in the guest's
(`guest-layout.ts`). `~/` and a relative path in the project lead to one file in both. A guest path in full does
not (`/tmp/id` too), nor a relative one out of the project (`../../rifty/id`), nor `gitdir:home/`:

```sh
printf '[user]\n\tname = Inc\n' > /home/rifty/id
git config user.name Own
git config include.path /home/rifty/id   # or: includeIf.gitdir:/home/project/.path = ~/id
git config user.name                     # terminal: Inc
```

A commit from the panel is by `Own`, without a word of it. What the panel takes from settings:
`user.name`, `user.email` (`owner-git-commit-identity.ts`), `core.filemode`, `core.autocrlf` (status,
stage, discard, commit). Before A32 it read no included file at all.

**An include that stops git, in the panel.** `git config include.path config` (a cycle), a directory, `~bob/x`: each
git command stops. The project opens, Source Control shows the refusal and is back after an edit of `.git/config`
in the terminal (`tests/e2e/scm-broken-git-config.spec.ts`). Not where the project has no commit yet: the first
commit of a starter stops the open (`playground/starter-initial-commit-git-refusal-keeps-project-closed`).

**The panel can be behind after an edit of an included file.** Read in the code, not run: `scm-revision-reach.ts`
takes a path outside the project (`~/id`), or one git ignores, for one that cannot change what the panel shows. So an
edit of such an included file in the terminal (`core.filemode`, a bad line) shows at the next write in the
project that counts, or when the GIT tab is opened. Nothing is lost.

**Not in scope.** Includes in files rifty does not read at all: global and system files (compat `config`).

**git's own quirk, followed where it is consistent.** A tree that stops git (an 11th file deep, a url
`hasconfig:` forbids) on the side of `onbranch:`: git 2.53 reads for its pager first with `onbranch:` false, and
its ref store, asked in the middle of a read, reads the config again. Its paged forms (`config --list`,
`--get-all`, `--get-regexp`) then print lines or name other paths before they stop with 128; `config <key>`,
`status`, `log` print nothing. The same with the tree on the side of `config.worktree`. rifty prints nothing
in all of them. Probe:

```sh
git init -q -b main r && cd r
printf '[includeIf "onbranch:main"]\n\tpath = a\n' >> .git/config
printf '[include]\n\tpath = config\n' > .git/a
git config --list; echo $?     # 2.53: the lines, then the same fatal, 128
git config core.bare; echo $?  # 2.53: fatal: exceeded maximum include depth (10) …, 128
```

Of 5000 generated trees 150 are of this kind (`packages/shell/tests/git-config-include-generated.integration.test.ts`
compares their paged forms by status). git 2.56.1, beside rifty over the first 1000 of them, answers as 2.53.

## Direction

Aliases: expand `alias.*` before the verb is looked up, a `!` one through the shell. Readers: take the value
from `getSetting` and hand isomorphic-git the joined config in `isomorphic-config.ts`. Panel: git over the
guest's view of the project.
