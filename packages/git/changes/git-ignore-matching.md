### Changed

- `statusSkips` is also `true` for an ignored path that only HEAD has.

### Added

- `ignored` tells which of the given paths the ignore rules cover.

### Fixed

- `status` and `add` read ignore rules as git does: a file inside an ignored directory stays ignored whatever a `.gitignore` there says, and a rule such as `!keep.log/` brings a directory back.
- `status` no longer lists an ignored file as untracked beside its staged deletion.
- `add` of a missing path that rules cover fails, as for any other missing path. Before, it did nothing without `force`.
- `add` of a directory that is gone stages its deletion. Before, it failed.
- `add` of a file inside a directory the index still has as a file replaces that entry. Before, the new file could be left out.
- `status` and `add` see the files that stand in the place of a submodule taken out of the index. Before, they were left out.
- `add` of a directory reads and writes the index once per 100 files or 1 MB, and takes a list of paths. Before, it did so for each file: 1000 files took 3 s.
- `status` and `add` refuse a `core.ignorecase` that is neither a word for true or false nor `0` or `1` (`+1`, `1k`, which git takes) with `NotImplementedError`. Before, they ignored it.
