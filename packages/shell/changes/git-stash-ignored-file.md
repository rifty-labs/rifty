### Fixed

- `git stash pop` and `git stash apply` refuse where git refuses, instead of overwriting an untracked file that rifty took for an ignored one (`[!g]one`, `[^g]one`, `?` beside a non-ASCII letter).
- The same with `git config core.ignoreCase false`, which was taken for `true`, and in a repository made by `git clone`, where rules matched without case.
- `git config <key> <value>` writes what git and rifty read back: `\`, `"`, newlines, tabs and outer blanks in a value, a key with a digit (`alias.l1`, was lost without a word), a key whose line in the file is not in git's usual form.
- A `.git/config` with a line git cannot read stops every command of that repository but `git init` before it writes, as in git. An unknown escape (`\d`) in a value is still taken as written.
- `git remote remove` no longer deletes a section below the remote whose header has a comment (`[core] # mine`).
- `git stash push` takes the author's name and email as `git commit` does, also from lines isomorphic-git cannot read.
