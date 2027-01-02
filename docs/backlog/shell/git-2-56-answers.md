---
area: shell
status: draft
title: Commands whose answer changed between git 2.53 and 2.56
created: 2026-12-24
why: "rifty's git was compared with git 2.53.0; CI's image and new installs have 2.56.1, which says some things otherwise"
sources: [git 2.53.0 and 2.56.1 side by side on the same commands, release notes 2.54.0 to 2.56.1]
code: [packages/shell/src/commands/git.ts, docs/public/compat/git.md]
---

## Question

Which version does rifty follow where they differ? Merged lines follow 2.54 and later (#1464); all else was compared with 2.53.0.

## Context

The same commands in the same repositories, only what differed. rifty was not run on these, but where the row says so.

| Command | git 2.53.0 | git 2.56.1 |
|---|---|---|
| `status -h`, `commit -h`, `merge -h` | exit 129 | exit 0 |
| `stash` refuses: `pop` over a changed file, `pop` and `drop` with nothing stashed, `store` and `apply` of an unknown id, `--index` that does not apply | exit 1; for now rifty too | exit 128; a merge conflict stays 1 |
| `config x.y=z` | `error: invalid key: x.y=z`, 1 | `error: missing value to set to the variable 'x.y=z'` and a hint, 129 |
| `diff -U-1` | 0 | `error: --unified expects a non-negative integer`, 129 |
| `push origin/main` | `'origin/main' does not appear to be a git repository` | `'origin/main' is not a valid push target` and a hint, both 128 |
| `mv a no/dir/a`, no such directory | `renaming 'a' failed: No such file or directory` | `destination directory does not exist, source=a, destination=no/dir/a`, both 128 |
| `mv b l/`, `l` a link to a directory without a `b`; `mv b l/new` | 0, and the index names `l/b`, below the link | `destination is beyond a symbolic link, source=b, destination=l/b`, 128 |
| any writer beside `.git/index.lock` | five lines, `… remove the file manually to continue.` | `… in this repository, or the lock file may be stale`, both 128; rifty follows |
| `apply bad.patch`, corrupt | `corrupt patch at line 6` | `corrupt patch at bad.patch:6`, both 128 |
| `add -A -u` | `options '-A' and '-u' cannot be used together`; rifty too | `options '-u/--update' and '-A/--all' cannot be used together`, both 128 |
| `checkout far`, `switch far`, two remotes have it | a hint with `origin/<name>` | the hint names the remotes, and `switch` says `git switch --track` |
| `trap '' INT; git push` over a `pre-push` hook | the hook is started ignoring INT (`SigIgn` 2): `trap … INT` in it is deaf; rifty too | the hook hears INT, as commit hooks do in both |
| a SIGPIPE to `git commit` while a hook runs | git dies of it, 141; rifty too | git ignores it (`SigIgn` 1000), and the hook is started so; the hook's answer, 1 |

The last two: `/proc/<pid>/status` in containers of each version, 2027-01-01; rows of `shell-command-group-signal.parity.test.ts`.

Both git 2.53 and 2.56 print the full status for `commit -m x` with nothing to commit, with or without paths (`On branch …` or `HEAD detached at …`, untracked files and hints when applicable). rifty prints only the last line.

`git maintenance` packs by another strategy since 2.54 and goes on in the background after a command: a test that reads the host's `.git` right after
one can meet files that vanish (`branch -M mine is refused aloud` in `git-switch-tree.integration.test.ts`, once, on `objects/maintenance.lock`).
