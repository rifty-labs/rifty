### Added

- `git checkout -B`, `git switch -C` and `git checkout --detach`; `git switch --detach` without a commit.
- `git checkout -b <name> origin/<branch>` makes the new branch follow the remote one.

### Fixed

- `git checkout -b <name> <commit>` and `git switch -c <name> <commit>` bring the commit's files. Before, the old files stayed and the next commit recorded them.
- `git checkout` and `git switch` refuse to overwrite staged changes and untracked files, with git's text. Before, staged changes were lost. Files ignored by git are overwritten, as in git.
- `git checkout <branch> --` switches. Before, it did nothing and said nothing.
- `git checkout -b <name> <commit> -- <path>` is refused, as in git. Before, the path was dropped and the switch went ahead.
- `git checkout HEAD` stays on the branch. Before, it detached HEAD.
- Local changes carried to another branch are listed on stdout, as git does.
