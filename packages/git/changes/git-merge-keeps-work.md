### Changed

- `pull`: `ref` is the remote's branch to merge into the current one, not a local one.
- `merge`, `cherryPick` and `pull` take `cwd`; `MergeRefusedError` is what they throw where they would lose uncommitted work.

### Fixed

- `merge`, `cherryPick` and `pull` no longer lose uncommitted work. Before, `merge` wrote every file of its result over the disk and the index, also when there was nothing to merge.
- `merge` removes the files the other branch deleted.
- A `pull` that is refused leaves the branch where it was. Before, the branch had already moved.
- `pull` of another branch merges it into the current one. Before, it merged into the local branch of that name and switched to it.
- A conflict in `merge`, `cherryPick` or `pull` throws `NotImplementedError('git.<verb>.conflict')` that names the files and says nothing was started. Before, the error advised to fix the conflicts and commit, and that commit lost the other branch's changes.
