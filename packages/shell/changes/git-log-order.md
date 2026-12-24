### Fixed

- `git log` after a merge lists each commit once and in git's order, also for commits of one second.
- `git log -- <path>` lists the commits git lists: after a merge, for a directory, and for a file that is gone. A glob is refused by name.
