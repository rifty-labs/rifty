### Added

- `log` takes `not`: the commits `ref` reaches and `not` does not (`<not>..<ref>`). `filepath` can be a directory.

### Fixed

- `log` gives each commit once and in git's order. Before, a commit two branches come from was given twice where commits have the same second or a clock was behind.
- `log` of a file follows parents, as git does, and lists the history of a file that is gone. Before, it compared neighbours by date, so after a merge commits were missing or did not touch the file, and a file missing from the first commit was an error.
