### Added

- `git commit` takes paths, `-F`, `-q`, `--allow-empty`, `--no-edit`, `--author`, `-i` and `-o`.

### Changed

- `git commit` prints git's text: `[main (root-commit) 1a2b3c4] …`, the files and lines changed. It tidies the message as git does.

### Fixed

- `git commit --amend` keeps the author and the date of the commit it replaces.
- `GIT_AUTHOR_DATE` and `GIT_COMMITTER_DATE` in the forms of `git help commit` count for `commit`, `tag`, `merge`, `cherry-pick` and `revert`; a date rifty cannot read is refused. Before, all but bare seconds silently became the current time.
- The committer and the tagger come from `GIT_COMMITTER_*`, then the configuration, and their date is now, not the author's. `author.*` and `committer.*` settings count.
- A refused `git commit -a` leaves the index as it was.
