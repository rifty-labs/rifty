### Fixed

- `git fetch` no longer moves a local branch git keeps: it refuses the checked-out branch under `+refs/*:refs/*` or `git fetch origin heads/main`, and leaves a branch an unforced `fetch` line would move backwards, printing ` ! [rejected] … (non-fast-forward)` with exit 1. `git fetch` with `^refs/heads/<current>` beside a branch mirror, and `git fetch origin HEAD` beside `refs/heads/side:refs/heads/main`, now succeed as in git.
