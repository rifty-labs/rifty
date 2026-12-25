### Fixed

- `fetch()` throws `CheckedOutBranchError` where a remote's `fetch` setting (`+refs/heads/*:refs/heads/*`) would put a branch of the server where HEAD is; it moved the branch, and its own commits were in no ref. `pull()` throws `NotImplementedError('git.pull.into-current-branch')` there: git moves the files too.
