### Added

- `nextCommit()` puts a commit together, for some paths too, and leaves index and refs alone; `makeCommit()` makes it; `commitStat()` counts the lines a commit changed. `pull()` takes a `committer`.
- `parseDate()` reads a date as git does in `GIT_AUTHOR_DATE`; it throws `DateFormatError`. `cleanIdent()` tidies a name and an address as git does; it throws `IdentError` for an empty name.

### Changed

- `GitFs` has a `rename`.

### Fixed

- `init()` and `clone()` write `core.filemode = true`: git and rifty see `chmod +x` in a repository rifty made.
