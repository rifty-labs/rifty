---
area: shell
status: draft
title: "git does not read the files `[include]` names, nor `alias.*`"
created: 2026-12-31
why: a bare `git push` goes to `origin`, with status 0, where git sends to the remote an included file names; a hook's check by an alias passes
sources: ["PR #2171 review", "PR #2151 review", git 2.53.0]
code: [packages/git/src/repo-config.ts, packages/git/src/git-push.ts, packages/shell/src/commands/git.ts]
---

## Context

Both beside git 2.53.0, 2026-12-31; rifty over `git http-backend`.

**Included files.** `branch.<name>.pushRemote` and `remote.pushDefault` in a file that `[include]` or
`[includeIf "gitdir:**"]` of `.git/config` names. `origin` and `fork` are two empty bare repositories:

```sh
git init -b main r && cd r && git commit --allow-empty -m one
git remote add origin <origin> && git remote add fork <fork>
git config push.default current
printf '[include]\n\tpath = extra\n' >> .git/config
printf '[branch "main"]\n\tpushRemote = fork\n' > .git/extra   # or: [remote] pushDefault = fork
git push                                                       # `push -u`: the same
```

| | sent to | status |
|---|---|---|
| git | `fork` | 0 |
| rifty | `origin`, no word of the file | 0 |
| both, `pushRemote` in `.git/config` itself | `fork` | 0 |

The user sees only the address after `To`. `git config` refuses `--list`, `--get-all`, `--get-regexp`,
`--show-origin` and a key `.git/config` lacks (`git.config.include`); of a key both files set it prints the
value of `.git/config`, 0, where git prints the included one if it comes later. `git commit` takes
`user.name` and `user.email` of `.git/config` over later included ones, without a word. Other settings passed over in one: `shell/git-ignore-matching`, `shell/git-merge-result`,
`shell/git-log-other-forms`, `shell/git-hooks-do-not-run`, `shell/git-branch-other-forms`.

**Aliases.** After `git config alias.cur 'symbolic-ref --short HEAD'`, `git cur` prints `main` in git. rifty:
`git: 'cur' is not a git command`, 1; a shell alias (`!echo x`) too. A `pre-push` that takes it with `$(…)`
and no `set -e`:

```sh
b=$(git cur)
if [ "$b" = main ]; then echo "no push from main" >&2; exit 1; fi
```

`git push origin main`: git stops, 1; rifty sends, 0, and the line above is on stderr. The same way out as
for a verb rifty lacks (`shell/git-verbs-tools-call`).
