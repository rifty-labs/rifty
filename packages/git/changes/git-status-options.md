### Changed

- `init()` takes the name of the first branch and answers `{ fresh }`: whether there was no repository yet.

### Fixed

- An index of version 3 (a sparse checkout, `skip-worktree`, `git add -N`) or 4 is refused by name again, `git.index.version-3`. isomorphic-git 1.45 reads version 3 without its flags, and a commit deleted the files left out of the disk.
