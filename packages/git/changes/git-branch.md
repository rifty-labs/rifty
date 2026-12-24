### Added

- `branch(input)` makes or renames a branch, or deletes several; `branches(which)` lists local and remote branches, with `verbose` also the subject and how far each is from its upstream. `BranchRefusal`: why a branch cannot take its new name.

### Fixed

- The subject of a commit left behind is its whole first paragraph, as in git, not the first line.
