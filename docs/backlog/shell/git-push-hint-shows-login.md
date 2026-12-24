---
area: shell
status: draft
title: A refused git push prints the login of an address the config has in place of a remote's name
created: 2026-12-24
why: the hint of the refusal goes to logs and screenshots with the password in it; git prints it too.
sources: ["PR #1494 review: isomorphic-git 1.38.5 and 1.45.16, host git 2.53.0"]
code: [packages/git/src/git-push.ts, packages/git/src/git.ts]
---

## Context

`branch.main.remote = http://user:pw@host/b.git`, no `branch.main.merge`, then `git push`:

```
fatal: The current branch main has no upstream branch.
To push the current branch and set the remote as upstream, use

    git push --set-upstream http://user:pw@host/b.git main
```

git 2.53.0 prints the address with the login here as well. Nothing is sent.

Both print it also on a detached HEAD with `remote.pushDefault` set to an address, and with
`push.default=upstream` (git 2.53.0, 2.56.1). rifty drops it where a remote has the same login.

`addresses()` in `git.ts`, by which logins are cut out of errors, knows the addresses given and those of
the remotes, not the values of `branch.<name>.remote`, `branch.<name>.pushRemote` and
`remote.pushDefault`.
