### Added

- `branch({ op: 'follow', name, upstream })` sets what a branch follows, `track` does it for a new one. `branches(which)` takes `contains` (commits, any of which a branch has) and `follows`; an entry has its full `ref` and git's `short` name. `MissingUpstreamError`: the branch to follow is not there.

### Fixed

- `<rev>~<n>` in a packed repository does not read the index of the pack again at each step.
- A start point that two remotes fetch into one ref is refused as ambiguous, as git does, not taken for the first of them.
- A branch whose file under `.git/refs/heads` is a link is not made, forced or renamed to through the link: `NotImplementedError('git.refs.link')`, and nothing changes. So is a rename where a reflog is a link.
- A replacement fetched to `refs/replace/origin/<oid>` is seen: deleting a merged branch, `-vv` and leaving a detached HEAD refuse `git.history` there, as they do for `refs/replace/<oid>`.
