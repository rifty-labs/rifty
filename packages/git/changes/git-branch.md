### Added

- `branch(input)` makes, renames or deletes a branch; `branches(which)` lists local and remote branches, with `verbose` also the subject and how far each is from its upstream. `BranchRefusal`: why one branch was not deleted.

### Fixed

- The subject of a commit left behind is its whole first paragraph, as in git, not the first line.
