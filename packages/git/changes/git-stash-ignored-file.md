### Fixed

- `stash('pop')` and `stash('apply')` no longer overwrite an untracked file git keeps. Ignore rules such as `[!g]one`, `[^g]one`, or `?` beside a name with a non-ASCII letter were read as covering it; `stash` now reads the rules as git does.
- `stash('pop')` and `stash('apply')` read `core.ignorecase` as git does when the key is written `ignoreCase` or a tab stands beside its value: `false` was taken for `true`, `true` for `false`, and a file git keeps was overwritten. A value rifty cannot read is refused.
- `clone()` writes `core.ignorecase = false`, as `init()` does, not `true`: in a clone, `stash('pop')` took the rule `TODO` for a file `todo` and overwrote it.
