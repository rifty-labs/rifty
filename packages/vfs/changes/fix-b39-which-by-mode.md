### Added

- `FsSync.modesKept`: `false` where no mode outlives a reload (the OPFS per-file layout), `true` for the replica (`OpfsFsSync` says it, a link view its store's); absent: modes are kept. Where not, `which` and `command -v` search as a start does, not by the execute bit.
