### Fixed

- A new project's `.git/config` says `ignorecase = false`, as `git init` finds it here: with `true`, `git stash pop` overwrote `Debug.LOG` under the rule `*.log`.
