### Changed

- `init()` takes the name of the first branch and answers `{ fresh, gitdir }`: whether there was no repository yet, and where it is.

### Fixed

- An index of version 3 (a sparse checkout, `skip-worktree`, `git add -N`) or 4 is refused by name again, `git.index.version-3`. isomorphic-git 1.45 reads version 3 without its flags, and a commit deleted the files left out of the disk.
- `git branch -vv` and `git branch -d` read an upstream in `.git/config.worktree` where `extensions.worktreeConfig` is on, as git does. Before, they passed over it.
