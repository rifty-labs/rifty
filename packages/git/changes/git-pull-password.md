### Fixed

- `pull()` no longer writes the name and the password of an `https://user:password@host/…` address into the merge commit's message. It also leaves out the `.git` at its end, as git does.
- Errors of `clone`, `fetch`, `pull`, `push` and `lsRemote` no longer show the name and the password of an address.
