### Fixed

- `git stash pop` and `git stash apply` refuse where git refuses, instead of overwriting an untracked file that rifty took for an ignored one (`[!g]one`, `[^g]one`, `?` beside a non-ASCII letter).
- The same with `git config core.ignoreCase false`, which was taken for `true`, and in a repository made by `git clone`, where rules matched without case.
- `git config <key> <value>` writes `\`, `"`, newlines, tabs and outer blanks so that git and rifty read the same value back.
