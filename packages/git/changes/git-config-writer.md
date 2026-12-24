### Fixed

- `addRemote()` and `clone()` write `.git/config` as git does. A `"` in a remote's name or url, or in the name of a cloned branch, made the config unreadable. A name git refuses is refused.
- isomorphic-git is given every setting in a form it reads: `core.autocrlf`, `core.filemode`, remotes and `branch.*` count under a header with a comment, beside a tab, and in values that go on over two lines.
- `clone()` into a directory with an empty `.git` writes `core.ignorecase = false`.
- `deleteRemote()` of a remote that is not there and `addRemote()` of one that is throw `RemoteError`.
- `listRemotes()` lists remotes by name, one without a url too.
- `stash('push')` keeps a `\` in `user.name`; it was doubled.
- `getConfig()` refuses a value with an escape git does not know (`\d`).

### Added

- `stash()` takes the author of its commits as its last argument.
