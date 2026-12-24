### Added

- `branch({ op: 'follow', name, upstream })` sets what a branch follows, `track` does it for a new one. `branches(which)` takes `contains` (commits, any of which a branch has) and `follows`; an entry has its full `ref` and git's `short` name. `MissingUpstreamError`: the branch to follow is not there.

### Fixed

- `<rev>~<n>` in a packed repository does not read the index of the pack again at each step.
- A start point that two remotes fetch into one ref is refused as ambiguous, as git does, not taken for the first of them.
- A branch written where `.git/refs/heads` has a link takes the place of the link; the file it leads to stays as it is.
