### Added

- `git log` takes `--stat`, `--numstat`, `--shortstat`, `--name-only` and `--name-status`; `git diff` takes `--numstat`, `--shortstat` and `--stat=<width>`.

### Changed

- `git diff` takes `a..b` and `a...b`; a pattern, which it took for a name, it refuses.
- `git diff --stat` lays out names, numbers and bars as git does, with the sizes of binary files, and goes by the width of the terminal and `COLUMNS`.
- The lists and counts of `git diff` no longer run out of memory on long files. Between two commits they show submodules and changes of mode; with a conflict in the index they are refused by name.
