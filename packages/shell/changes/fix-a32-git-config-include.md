### Fixed

- `git config` (unscoped `--get`, `--get-all`, `--get-regexp`, `--list`, `--show-origin`), `git push`, `git commit`, `git status`, `git branch -vv`/`-u` and the other verbs read the files `[include]` and `[includeIf]` name, as git 2.53; `--show-origin` names the included file, quoted as git quotes it. `--local` reads `.git/config` alone, as git does. `git push` no longer goes to `origin` where an included file names another remote, and `git commit` no longer signs `rifty <rifty@localhost>` where only an included file sets `user.*`.
