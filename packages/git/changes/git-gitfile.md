### Fixed

- `init()` where `.git` is a file leaves the repository it names as it is. In a linked worktree it replaced `HEAD`. A file that names no repository is an `ENOENT`; before, one was written over what was there.
