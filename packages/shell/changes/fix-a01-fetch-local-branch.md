### Fixed

- `git fetch` no longer moves or prunes a local branch git keeps: it refuses the branch a worktree is on under `+refs/*:refs/*` or `git fetch origin heads/main`, and leaves a branch an unforced `fetch` line would move backwards, printing ` ! [rejected] … (non-fast-forward)` with exit 1; `--prune` keeps what a `^` line leaves out. `git fetch` with `^refs/heads/<current>` beside a branch mirror, and `git fetch origin HEAD` or `git fetch --tags origin <other>` beside one, now succeed as in git. `git fetch origin HEAD` moves `FETCH_HEAD` alone, no `refs/remotes/origin/<branch>`.
