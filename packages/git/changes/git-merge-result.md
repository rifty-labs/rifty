### Changed

- `cherryPick` requires `committer`.
- `merge` takes any revision, not only a branch, and works on a detached or unborn HEAD.

### Fixed

- `merge`, `cherryPick` and `pull` compute the merged files themselves instead of isomorphic-git's merge. Before, a file changed on both sides was read as UTF-8, so binary and latin1 files were damaged, with no error.
- The merge starts from the best common ancestor. Before, it took the nearest one: after merges of older branches an undone change could come back.
- One new file with two modes throws `NotImplementedError('git.<verb>.conflict')`. Before, it was merged with no error.
- Lines are paired as git pairs them. Before, a merge could go through where git stops, bring a deleted line back or double a moved one.
- Two best common ancestors are merged first, as in git. If they conflict, or there are more, `NotImplementedError('git.<verb>.criss-cross')`.
- In a shallow clone the last commits have no parents, as in git, for `merge`, `cherryPick`, `show` and `side~1`. Before, a cherry-pick of one could leave files out.
- A name in a revision is the ref git takes. Before, a broken ref stopped the search, the target of a symbolic one was looked up as a short name, and one that leads to itself never ended.
