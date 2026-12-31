# Temp files of a worktree

```sh
export TMPDIR="$(node tools/worktree-tmp/src/cli.mjs)"
```

In each shell that installs, tests, builds or runs a browser. A branch without the file:
`export TMPDIR="$(git show origin/main:tools/worktree-tmp/src/cli.mjs | node --input-type=module -)"`.
The one test that wants it unset: `traps.md` isolate-host-local-reds.

- The folder is `~/.cache/rifty/tmp/<worktree>-<hash>`: one per worktree, the same on every call until it is closed, shared
  by the threads and delegates working in it. Never inside a checkout: there `npm prefix` names rifty and
  `require.resolve` finds rifty's packages, so an install or a comparison with Node lies.
- It is disposable. T3 deletes it when the last thread of the worktree settles (auto-settle on merge
  included), without asking; a thread opened again gets an empty one. A folder whose worktree git no
  longer knows goes at the next settle of a thread of the same clone.
- What someone will read later never lives there. A number, log or report you cite → the PR text or
  the item's `docs/backlog/**/reference/`; else the place your brief names.
- A second copy of rifty: `git worktree add "$TMPDIR/<name>"`, never `git clone`. Its uncommitted edits
  (index and files) and commits on no branch, the ones HEAD has left too, are saved first as
  `refs/closed-tmp/<folder>/<copy>/<commit>` (`git for-each-ref refs/closed-tmp`). Not saved: files git
  ignores, a clone, copies of other repositories.
- A copy a commit cannot carry (unfinished merge, rebase, cherry-pick, revert or bisect, a repository
  inside it, `git worktree lock`) keeps the whole folder: `.closing` in it says why, the worktree gets a new
  folder (`-2`), and the worktree's own next close, or any close once the worktree is gone, retries.
  List them: `tail -n +1 ~/.cache/rifty/tmp/*/.closing`.

Deletion = `node tools/worktree-tmp/src/cli.mjs close`, run by T3 as the project script with `runOnSettle`.
A checkout without T3: run it before `git worktree remove`.
In a shared clone it deletes the folders of all worktrees git no longer knows, not only its own.
