### Fixed

- `stash('pop')` and `stash('apply')` no longer overwrite an untracked file git keeps. Ignore rules such as `[!g]one`, `[^g]one`, or `?` beside a name with a non-ASCII letter were read as covering it; `stash` now reads the rules as git does.
- `stash('pop')` and `stash('apply')` read `core.ignorecase` as git does when the key is written `ignoreCase` or a tab stands beside its value: `false` was taken for `true`, `true` for `false`, and a file git keeps was overwritten. A value rifty cannot read is refused.
- `clone()` writes `core.ignorecase = false`, as `init()` does, not `true`: in a clone, `stash('pop')` took the rule `TODO` for a file `todo` and overwrote it.
- `setConfig()` writes `.git/config` as git does. A `\`, `"`, newline, tab or outer blank in a value is escaped: a `\` at the end of a value joined the next line to it, a second line was lost. A key with a digit (`alias.l1`) was not written at all. A key whose line had a tab before `=` or went on over two lines kept its old value. An invalid key is refused. A key under a header with a comment (`[core] # mine`) moves to a section of its own at the end of the file.
- `getConfig()` returns the text as written (`yes`, not `true`) and refuses a config with a line git cannot read (an unknown escape such as `\d` is kept as written).
- `deleteRemote()` deletes the remote's own sections only. A section below it with a comment beside its header (`[core] # mine`) went with it, and so did `core.ignorecase`.
- `checkout()` that creates a branch from a remote one refuses a config git cannot read before HEAD moves, and finds `branch.autoSetupMerge` under a header with a comment.
