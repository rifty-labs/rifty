### Added

- `git ls-files` lists tracked, modified, deleted and untracked files, including tags, NUL separators and standard exclusions.
- `git status`, `git diff` and `git ls-files` accept read pathspecs including `*.js`, `:(glob)**/package.json`, `:(top)` and exclusions.
- `git show --name-only --pretty=format: <commit> -- <paths>` lists the changes of one commit.

### Fixed

- A hook that asks `git diff --cached --name-only --diff-filter=ACM -- "*.js"` gets the staged files; the pattern was refused and `xargs` got an empty list.
- `git diff <range> --` names a range it does not know as git does, so `jest --changedSince=<no such branch>` prints git's text.
- Text patches for additions and deletions include Git mode and index headers, hunk ranges and the missing final newline marker.
- `git diff <path>` without `--` refuses a path that is not on the disk, as git does.
- `git apply` creates and deletes empty files and keeps the execute bit of a new file. It takes one directory off the names of a patch whatever its name; with `--src-prefix=x/` it changed another file. A patch of `diff -u` applies from a subdirectory (it did nothing and said 0) and with several files. A patch git refuses for a name is refused whole. A byte order mark stays in the file; a file or a patch that is not UTF-8 is refused (its other lines were changed).
- `git diff` lists a file that became a link to the same bytes; its patch, and that of `git show`, is a deletion and an addition, as git writes it.
