### Added

- `pull` reads `pull.ff`, `branch.<name>.rebase` and `pull.rebase`, and takes `fastForward` and `rebase`; `merge` reads `merge.ff`.
- `MergeStoppedError`: git ends the command here whatever the files are; `reason` says why.

### Changed

- `merge` takes `fastForward: 'allow' | 'never' | 'only'` in place of `fastForwardOnly`.
- `pull` of a diverged branch without a setting, `rebase` or `fastForward` throws `MergeStoppedError`, as git refuses it. Before, it merged.
- A `pull` that needs a rebase throws `NotImplementedError('git.pull.rebase')`. Before, it merged.
- `cherryPick` of a change that is already there throws `MergeStoppedError`. Before, it made an empty commit.
