### Added

- `log` takes several revisions (`a..b`, `a...b`, `^a`) and paths, `skip`, `firstParent` and `merges`; a range is written `a..b` in `ref`. `refs` lists every ref with its commit.

### Changed

- `log` and `show` give the message of a commit as it is stored: its CRs, its newlines at the end, its `encoding`.
