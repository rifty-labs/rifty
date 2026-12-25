### Added

- `git merge` and `git pull` take `--ff`, `--no-ff` and `--ff-only`, and `git pull` takes `--rebase` and `--no-rebase`. `merge.ff`, `pull.ff`, `pull.rebase` and `branch.<name>.rebase` are read from `.git/config`.

### Changed

- `git pull` of a branch that has diverged asks how to reconcile it (exit 128), as git does; `git config pull.rebase false` or `--no-rebase` merges. Before, it merged unasked.
- `git pull` that needs a rebase is refused by name. Before, `pull.rebase` was passed over and it merged.
- `git cherry-pick` of a change that is already there exits 1. Before, it made an empty commit.

### Fixed

- `git merge` and `git pull` of an annotated tag no ref here has by its name make a merge commit, as git does. Before, the branch moved.
