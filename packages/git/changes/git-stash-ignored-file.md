### Fixed

- `stash('pop')` and `stash('apply')` no longer overwrite an untracked file git keeps. Ignore rules such as `[!g]one`, `[^g]one`, or `?` beside a name with a non-ASCII letter were read as covering it; `stash` now reads the rules as git does.
