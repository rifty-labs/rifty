### Added

- `FsSync.modesKept`: `false` where no mode outlives a reload (the OPFS per-file layout), `true` for the replica (`OpfsFsSync` says it, a link view its store's); absent: modes are kept. Where not, `which` and `command -v` find what a start finds: the execute bit counts for a bash script only.
