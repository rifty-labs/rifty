### Added

- `move()` renames an entry of the index.

### Changed

- `createTag()` answers whether it tagged a tag, resolves revisions and throws `TagRefusal`.

### Fixed

- `clone({ singleBranch: true })` brings the tags of the commits it has, and the clone follows that branch alone: `fetch()` and `pull()` stay with it.
