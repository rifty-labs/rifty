### Fixed

- `addRemote()` and `clone()` write `.git/config` as git does. A `"` in a remote's name or url, or in the name of a cloned branch, made the config unreadable. A name git refuses is refused.
- isomorphic-git is given its settings in a form it reads: `core.filemode`, also as a number, remotes and `branch.*` count under a header with a comment, beside a tab, and in values that go on over two lines.
- `clone()` of a repository whose HEAD is a commit, not a branch, stands on that commit; it failed.
- `clone()` into a directory with an empty `.git` writes `core.ignorecase = false`.
- `deleteRemote()` of a remote that is not there or stands under a header git does not remove (`[Remote "o"]`), and `addRemote()` of one that is there, throw `RemoteError`.
- `listRemotes()` lists remotes by name, one without a url too.
- `stash('push')` keeps a `\` in `user.name`; it was doubled.

### Added

- `stash()` takes the author of its commits as its last argument.
