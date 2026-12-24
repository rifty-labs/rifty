### Added

- `git commit` takes paths, `-F`, `-q`, `--allow-empty`, `--no-edit`, `--no-verify`, `--author`, `-i` and `-o`. `-amend` is refused, as in git: it is not `-a -m end`.

### Changed

- `git commit` prints git's text: `[main (root-commit) 1a2b3c4] …`, the files and lines changed. It tidies the message as git does.

### Fixed

- `git commit --amend` keeps the author and the date of the commit it replaces.
- `GIT_AUTHOR_DATE` and `GIT_COMMITTER_DATE` in the forms of `git help commit` count for `commit`, `tag`, `merge`, `pull`, `cherry-pick` and `revert`; a date rifty cannot read is refused. Before, all but bare seconds silently became the current time.
- The committer and the tagger come from `GIT_COMMITTER_*`, then the configuration, and their date is now, not the author's. `author.*` and `committer.*` settings count.
- A `git commit -a` that is refused or fails leaves the index as it was.
- `git commit -a` commits a change of mode alone (`chmod +x`), and leaves out files marked `--assume-unchanged`.
- An empty name is refused; `<`, `>` and line ends in names and addresses no longer reach a commit or a tag.
- A commit on a branch whose file is empty or damaged is refused; before, it began a new history.
