### Fixed

- `git stash pop` and `git stash apply` refuse where git refuses, instead of overwriting an untracked file that rifty took for an ignored one (`[!g]one`, `[^g]one`, `?` beside a non-ASCII letter).
