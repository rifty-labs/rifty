### Added

- `stash` stores a created backup by object ID and restores the index separately from the worktree.

### Fixed

- Stash saves its objects, ref and log before resetting files. A failed restore keeps the backup. A push writes the index once.
