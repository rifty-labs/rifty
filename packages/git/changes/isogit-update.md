### Changed

- `isomorphic-git` `^1.45.16`. 1.38.5 held a fragment under LGPL-3.0-or-later (`@zenfs/core/path`); upstream replaced it in 1.44.16.
- `clone` into a directory whose `.git` has any ref, or is a file, refuses, as git does ("already exists and is not an empty directory"), before any request or write. It used to fetch and then check out the old local branch. If you called `clone` over a repository to update it, call `fetch` or `pull`, or remove the directory first.
- A login in an address is read as git reads it: `%40` is sent as `@`, a `:` in the password stays, a `\` is a part of it.
- A bare `?` or `#` in the login of an address is refused, also in that of a configured remote: write `%3F`, `%23`. git finds no host in such an address, or the one before the sign; before, a configured remote with one was asked.
- An `http:` address without its two slashes (`http:/host/x`) is refused by `clone` and `lsRemote`; git takes it for ssh.

### Fixed

- A storage error met by what a failed operation left running no longer fails the next operation, and what is left starts no more writes. With `isomorphic-git` 1.45, which `^1.38.5` already installs, `diff` of two commits followed by `status` was enough.
- A failed `clone` removes the `.git` it made, with or without `assertPortablePaths`.
- `merge <annotated tag>` works.
- `merge` no longer brings back a change that was merged and then undone, after a merge of an older branch.
