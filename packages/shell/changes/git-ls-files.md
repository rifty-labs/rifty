### Added

- `git ls-files` lists tracked, modified, deleted and untracked files, including tags, NUL separators and standard exclusions.
- `git status`, `git diff` and `git ls-files` accept read pathspecs including `*.js`, `:(glob)**/package.json`, `:(top)` and exclusions.
- `git show --name-only --pretty=format: <commit> -- <paths>` lists the changes of one commit.

### Fixed

- Text patches for additions and deletions include Git mode and index headers, hunk ranges and the missing final newline marker.
- `git diff <path>` without `--` refuses a path that is not on the disk, as git does.
- `git apply` creates and deletes empty files and keeps the execute bit of a new file.
- `git diff` lists a file that became a link to the same bytes; its patch, and that of `git show`, is a deletion and an addition, as git writes it.
