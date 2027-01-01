### Added

- `FsSync.modesKept`: `false` where no mode outlives a reload (the OPFS per-file layout), `true` for the replica, told through a link view; absent: modes are kept. `which` and `command -v` read the execute bit only where modes are kept.
