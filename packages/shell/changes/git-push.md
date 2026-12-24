### Added

- `git push` takes several refspecs, `tag <name>`, `-u`, `-d`, `-n`, `-q`, `-v`, `--follow-tags` and `--porcelain`, and follows `push.autoSetupRemote`, `push.followTags` and `remote.<name>.push`.

### Changed

- `git push` prints git's rows, verdicts and advice, and ends with git's codes.

### Fixed

- `git push` with one remote that is not `origin` goes to that remote.
- `git push --tags` works against a remote without refs.
