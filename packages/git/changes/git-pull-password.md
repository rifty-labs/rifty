### Added

- `withoutLogins` cuts the name and the password of the given addresses out of a text.

### Fixed

- `pull()` no longer writes the name and the password of an `https://user:password@host/…` address into the merge commit's message. It also leaves out the `.git` at its end, and `branch 'HEAD' of`, as git does.
- Errors of `clone`, `fetch`, `pull`, `push` and `lsRemote` no longer show the name and the password of the address they are given, of the repository's remotes and of the CORS proxy.
- An address with its scheme in capitals (`HTTP://…`) is refused, as git refuses it. Before, `lsRemote` sent its name and password to the CORS proxy as a part of the path.
- A line of `.git/config` that git cannot read is refused by its number, not by its text: it may be an address with a password.
- `addRemote` and `clone` write an address with a `"` or a `\` as git does. Before, git could not read the config after that.
