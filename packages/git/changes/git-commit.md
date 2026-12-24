### Added

- `stageForCommit()` stages what a commit takes and can put the index back; `nextTree()` writes the tree of the next commit, for some paths too; `commitStat()` counts the lines a commit changed.
- `parseDate()` reads a date as git does in `GIT_AUTHOR_DATE`; it throws `DateFormatError`.
