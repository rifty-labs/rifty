### Added

- `git mv -v` and `-n`, `git clone -q`, `git --version`, `git -C <dir>` and `git --no-pager`.

### Changed

- `git tag`, `git mv` and `git clone` answer a wrong line with git's text and code.
- `git mv` no longer makes the directory it moves into: git refuses that.

### Fixed

- `git mv` leaves the unstaged edits of the file it moves unstaged. Before, it staged them.
- `git tag <name> <object>` takes `HEAD~1` and other revisions, and refuses names git refuses.
- `git clone --depth <n>` takes one branch and the tags of its commits. Before, it took the tip of every branch and every tag.
- `git clone --single-branch` brings the tags of its history.
