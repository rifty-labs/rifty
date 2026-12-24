### Changed

- `isomorphic-git` `^1.45.16`. 1.38.5 held a fragment under LGPL-3.0-or-later (`@zenfs/core/path`); upstream replaced it in 1.44.16.
- `clone` into a directory whose `.git` has any ref, or is a file, refuses, as git does ("already exists and is not an empty directory"), before any request or write. It used to fetch and then check out the old local branch. If you called `clone` over a repository to update it, call `fetch` or `pull`, or remove the directory first.

### Fixed

- A storage error met by what a failed operation left running no longer fails the next operation, and what is left starts no more writes. With `isomorphic-git` 1.45, which `^1.38.5` already installs, `diff` of two commits followed by `status` was enough.
- A failed `clone` removes the `.git` it made, with or without `assertPortablePaths`.
- `cherry-pick` over a changed, staged or untracked file it would replace refuses and keeps the file; it used to overwrite it and exit 0.
- `merge <annotated tag>` works.
