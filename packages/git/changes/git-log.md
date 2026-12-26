### Added

- `log` takes several revisions (`a..b`, `a...b`, `^a`) and paths, `skip`, `firstParent` and `merges`; a range is written `a..b` in `ref`. `refs` lists every ref with its commit, `shortIds` shortens names as git does.

### Changed

- A step of `main~300` no longer reads the pack again.
- `@` is `HEAD`.
- `log` and `show` give the message of a commit as it is stored: its CRs, its newlines at the end, its `encoding`.
