### Changed

- Breaking: `push()` takes an address and refspecs, and answers with what became of each ref. `pushTarget()` answers where `git push` goes by the configuration.

### Fixed

- `lsRemote({ forPush: true })` works over HTTP against a repository without refs.
