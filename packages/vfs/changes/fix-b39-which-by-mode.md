### Added

- `FsStat.modeKept`: `false` in the stats of the OPFS per-file layout, whose modes live in memory and do not outlive a reload; absent where modes are kept. It passes through every `FsSync` view and fs RPC; `which` and `command -v` then search as a start does, not by the execute bit. `node:fs` `Stats` do not carry it.
