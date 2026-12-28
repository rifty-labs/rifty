# Temp files of a worktree

```sh
export TMPDIR="$(node tools/worktree-tmp/src/cli.mjs)"
```

In each shell that installs, tests, builds or runs a browser. A branch without the file:
`export TMPDIR="$(git show origin/main:tools/worktree-tmp/src/cli.mjs | node --input-type=module -)"`.

- The folder is `~/.cache/rifty/tmp/<worktree>-<hash of its path>`: one per worktree, the same on every
  call, shared by the threads and delegates working in it. Never inside a checkout: there `npm prefix`
  names rifty and `require.resolve` finds rifty's packages, so an install or a comparison with Node lies.
- It is disposable. T3 deletes it when the last thread of the worktree settles (auto-settle on merge
  included), without asking; a thread opened again gets an empty one. A folder whose worktree is gone goes at
  the next settle of any thread.
- What someone will read later never lives there. A number, log or report you cite → the PR text or
  the item's `docs/backlog/**/reference/`; else the place your brief names.
- A second copy of rifty: `git worktree add "$TMPDIR/<name>"`, never `git clone`. Uncommitted edits and
  commits on no branch of such a copy are saved as `refs/closed-tmp/<folder>/<copy>/<commit>`
  (`git for-each-ref refs/closed-tmp`); files git ignores are not. A clone's are lost with it.

Deletion = `node tools/worktree-tmp/src/cli.mjs close`, run by T3 as the project script with `runOnSettle`.
A folder it could not save or delete stays and is printed as `kept`. A checkout without T3: run `close`
before `git worktree remove`.
