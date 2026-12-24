### Added

- `git status` takes `-b`, `-z`, `-u[no|normal|all]`, `--porcelain=v1`, `--long` and paths, and names the upstream with ahead/behind. Before, it ignored them with status 0, and simple-git read one file name and no branch.
- `git init <directory>`, `-b <name>` and `-q`. Before, `git init sub` made a repository in the current directory.

### Changed

- `git status` prints git's text. A directory with nothing in the index is one row, `dir/`; `-uall` lists its files.

### Fixed

- `git status --porcelain` quotes names as git does.
- An option `git status` or `git init` does not have is refused, with git's code: 129 for one git has not either, 128 for one rifty lacks.
- `git branch -vv` reads the upstream in `.git/config` as git does: a tab before `=`, a comment after a header, a line that goes on with `\`. Before, it refused.
- `git pull` in a Workbench terminal works where the remote's `fetch` setting keeps refs outside `refs/remotes` and `refs/tags`. Before, it ended with `contents write before preflight`.
