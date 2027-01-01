---
area: shell
status: draft
title: "A killed git writes and sends nothing more"
created: 2026-12-23
why: "`close` says the process is gone, and a push it was killed in still publishes the commit"
sources: [https://github.com/rifty-labs/rifty/pull/1210, https://github.com/rifty-labs/rifty/pull/2304]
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

Ctrl-C in the terminal, no hook, 2027-01-01: the verb ends its work, then the line returns 130. rifty: 400
files, the key 0, 5, 15, 30 ms after the start (`Shell` + Workbench `ForegroundPrograms`, memory store), the same
at each. git 2.53.0: 4000 files, SIGINT to its group at 10, 30, 60 ms; it leaves no lock file. The key must
come before the verb ends: in practice a large tree.

| | git 2.53.0 | rifty |
|---|---|---|
| **`git stash`** | no entry, the edits stay | **the entry is made, the edits are gone from the worktree** |
| **`git checkout .`** | part of the files restored (548, 1097, 3578 of 4000) | **every file restored** |
| `git add big` | the index as it was | all staged |
| `git rm -r big` | no file removed | all removed and staged |
| `git commit -a` | no commit, the index as it was | the same; the objects are written |

While a hook runs the key does end git (`inGroup`, `foreground-sh.ts`): the hook ends, git makes no
commit and sends nothing. A later stage of a pipeline starts after the key all the same (stages run one
after another): `node h.cjs | git commit -q -m next`, `h` exits 0 of the key: git 2.53.0 makes no commit, rifty
runs the hook and commits (2027-01-01).

Trap: `stash`, `checkout` and `mv` print `fatal: This operation was aborted` when their filesystem
starts to refuse; git prints nothing.
