### Fixed

- `git push origin feature` writes `feature` on the server. Before, a branch that follows `origin/main` went into `main` with status 0.
- `git push` without a branch is refused, as in git, when the upstream has another name or there is none.
- `git push <remote> <branch> --tags` sends the branch and the tags. Before, it sent the tags alone, and with `<branch>:<name>` lost them.
