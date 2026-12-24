### Fixed

- `init()` where `.git` is a file leaves the repository it names as it is. In a linked worktree it replaced `HEAD`. Where the file names a directory without `HEAD` it throws `ENOENT`; before, a repository was written there.
