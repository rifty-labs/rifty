### Fixed

- In a repository with `extensions.worktreeConfig`, `git push` without arguments goes to the `pushRemote` of `.git/config.worktree`, not to `origin` by its push lines; `git config <key>`, `--get-all`, `--show-origin` and `--list` without a scope read `config.worktree` after `.git/config`. A bad boolean for `extensions.worktreeConfig` stops repository commands with git's `fatal:` and 128, `git init` of that repository too.
- `git checkout` heeds `submodule.recurse` of `.git/config.worktree` only where `extensions.worktreeConfig` is on: a `false` there no longer lets a file take the place of a submodule with changes in it that `true` in `.git/config` guards.
