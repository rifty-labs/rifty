### Added

- `stash` stores a created backup by object ID and restores the index separately from the worktree.

### Fixed

- Stash saves its objects, ref and log before resetting files. A failed restore keeps the backup. A push writes the index once.
- `stash create`, `store` and `push` refuse a staged version whose object is lost, before any file is reset. `pop` and `drop` remove only the entry they were given. `pop --index` keeps its entry when a file whose staged version it restores was edited since.
- After a storage failure `stash` saves the refused objects again, so a retry can succeed.
