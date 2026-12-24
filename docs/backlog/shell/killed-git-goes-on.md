---
area: shell
status: draft
title: "A killed git writes and sends nothing more"
created: 2026-12-23
why: "`close` says the process is gone, and a push it was killed in still publishes the commit"
sources: [https://github.com/rifty-labs/rifty/pull/1210]
code: [packages/shell/src/commands/git.ts, packages/shell/src/child-commands.ts, packages/shell/src/repository-lock.ts]
---

## Context

A shell command started as a program is code of the caller's realm. `kill()`, `timeout` or Ctrl-C
end the process for its parent; the verb goes on until it is done. Ctrl-C in the terminal did so
before programs could start git. It keeps the repository's turn until it stops, so a later git waits.
Owner: the boundary "a dead process does nothing outside" of PR #1090.

Measured 2026-12-23 against git 2.53.0 (PR #1210 review), Node reports `SIGTERM` in both:

- `git add` or `git commit` over many files, killed at its first object: writes the rest, the index
  and the ref after `close`.
- `git apply -`, the whole patch written, stdin left open, `kill()`: at `close` the file holds the old
  text, 300 ms later rifty's holds the new one, git's the old.
- `git push origin main` to `git http-backend`, killed when its discovery GET arrives: rifty sends
  the POST and the remote has the commit; git sends none.

Trap: `stash`, `checkout` and `mv` print `fatal: This operation was aborted` when their filesystem
starts to refuse; git prints nothing.
