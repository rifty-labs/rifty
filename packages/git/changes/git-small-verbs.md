### Added

- `move()` renames an entry of the index in one write.

### Changed

- `createTag()` answers whether it tagged a tag, resolves revisions and throws `TagRefusal`, also for an object that is not there and a name another tag blocks.
- `clone()` answers whether the repository is empty; such a clone is on `main`, not on `master`.

### Fixed

- `clone({ singleBranch: true })` brings the tags of the commits it has, and the clone follows that branch alone: `fetch()` and `pull()` stay with it.
- `fetch()` and `pull()` write `FETCH_HEAD`, and revisions resolve it. `pull()` works on a branch without a commit.
- `fetch({ url })` and `pull({ url })` move no `refs/remotes/`, and need no remote. Before, another repository's branch became `origin/<name>`.
- `fetch({ prune: true })` with a branch named deletes no other `refs/remotes/`.
- A `clone()` that fails leaves no `.git` it made, and with one branch it writes the files last.
- `fetch({ pruneTags: true })` brings the server's tags; with `prune` it deletes those the server lacks. Before, it deleted all.
- `fetch()`, `pull()`, `clone()`, `lsRemote()` and `push()` reject where the server's list of refs breaks off. Before, they took what came for all of it.
