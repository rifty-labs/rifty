---
area: shell
status: draft
title: git push -u, and the settings and names a push still reads otherwise than git
created: 2026-12-24
why: git's own refusal of `git push` recommends `--set-upstream`, which rifty refuses; a few settings are passed over with status 0
sources: ["PR #1466 review: `git push` beside git 2.53 on `git http-backend`"]
code: [packages/git/src/git-push.ts, packages/shell/src/commands/git.ts]
---

## Context

- `-u` / `--set-upstream`: refused by name. Write `branch.<name>.remote` and `.merge` once the server
  took the ref.
- Passed over with status 0: `push.followTags=true` (git sends annotated tags too), a second `url` or
  `pushurl` of a remote (git writes to each), `url.<base>.insteadOf` and `pushInsteadOf` (git writes to
  the other address).
- The server has a branch and a tag `x`: `git push origin :x` deletes the tag, git refuses. The `-f`
  form of `topic:x` moves the tag. isomorphic-git's `onPrePush` does not say that both are there.
- `git push <url>` and `git fetch <url>` write `refs/remotes/origin/*`, or those of the branch's remote,
  whatever the address; git writes them only for the remote that has it.
- One remote only, not named `origin`: git takes it, rifty looks for `origin`.
- Refused where git works: `push origin v1:x` (git makes the tag `x`), `+topic`, `@`,
  `push.default=matching`, `push.autoSetupRemote`, `remote.<name>.push`, `remote.<name>.mirror`, a URL
  in `branch.<name>.remote`.
- `push --tags` and `push <remote> <ref> --tags` ask the server anew for every tag (`GET`, `POST` each); git
  sends all in one `POST`. At a ref the server or the client refuses rifty stops, status 128: the refs
  after it are not sent. git sends the rest, status 1.
- `git push --tags` in a repository without tags: git asks the receiver (`pushurl`, `remote.pushDefault`)
  and says `Everything up-to-date`, status 0. rifty asks `origin` and ends with 128, `Expected "# service=…`:
  `ls-remote` for a push speaks protocol 2, which has no such line.
