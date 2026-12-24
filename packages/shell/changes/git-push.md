### Added

- `git push` takes several refspecs, `tag <name>`, `-u`, `-d`, `-n`, `-q`, `-v` and `--porcelain`, and follows `push.autoSetupRemote` and `remote.<name>.push`.

### Changed

- `git push` prints git's rows, verdicts and advice, and ends with git's codes.

### Fixed

- `git push` with one remote that is not `origin` goes to that remote.
- `git push --tags` works against a remote without refs.
- `git push` shows no password of an address in its advice, nor in what the server says.
