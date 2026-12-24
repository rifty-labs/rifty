### Added

- `git status` takes `-b`, `-z`, `-u[no|normal|all]`, `--porcelain=v1`, `--long` and paths, and names the upstream with ahead/behind. Before, it ignored them with status 0, and simple-git read one file name and no branch.
- `git init <directory>`, `-b <name>` and `-q`. Before, `git init sub` made a repository in the current directory.

### Changed

- `git status` prints git's text. A directory with nothing in the index is one row, `dir/`; `-uall` lists its files.

### Fixed

- `git status --porcelain` quotes names as git does.
- An option `git status` or `git init` does not have is refused, with git's code: 129 for one git has not either, 128 for one rifty lacks.
- `git branch -vv` and `git checkout <branch of a remote>` read `.git/config` as git does: a tab before `=`, a comment after a header, a line that goes on with `\`. The first refused, the second did not see the remote.
