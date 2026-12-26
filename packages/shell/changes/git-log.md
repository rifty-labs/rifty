### Added

- `git log` takes several revisions and paths, `a...b`, `^a`, `--not`, `@`, `--all`, `--branches`, `--tags`, `--remotes`, `--skip`, `--reverse`, `--first-parent`, `--merges`, `--no-merges`, `--date`, `--decorate`, `-z`, every named `--pretty` style and git's `%` placeholders.
- `git stash list` takes the options of `git log`.

### Changed

- `git revert` keeps the spaces a subject begins with.
- Short names in `git log` and `git rev-parse --short` are as long as git's: by `core.abbrev`, the number of objects and the names that begin alike.
- `git log` and `git show` print the header git prints, with `Date:`. An option that rifty lacks is refused by name.
- A commit missing from the repository ends `git log` with git's `Could not read <id>` after the commits before it.
