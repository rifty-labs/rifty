### Fixed

- `fetchFrom`/`pullFrom` judge the refs the fetch actually writes: a `fetch` line that maps a server ref onto the checked-out branch (`+refs/*:refs/*`, `heads/main`) throws `CheckedOutBranchError` as git does, also where the server gained the ref after an earlier read; one that does not (a `^refs/heads/…` line, the server's `HEAD`) no longer throws. A ref under a line without `+` moves only by fast-forward; the others move and `FetchRejectedError` lists git's `[rejected]` lines.
