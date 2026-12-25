### Added

- `unmergedPaths` lists what a conflict left in the index.

### Changed

- `unstage` takes a list of pathspecs: a directory names what is in it. A callback hears of one that names nothing.

### Fixed

- `unstage` brings back a file that only HEAD has.
- `reset`, `unstage` and a restore of index and worktree put links and executables back with their mode. Before, the index had them as plain files where the disk had other content, and the next commit recorded that.
- `reset` and `unstage` keep a submodule in the index. Before, `reset` dropped it and the next commit deleted it.
