### Fixed

- In a submodule or a linked worktree inside another repository, `git` worked on that outer repository: `git branch -d`, `git reset --hard` and others changed it. Where `.git` is a file, git commands are now refused with `git.gitfile`, status 128. `git init` in a linked worktree replaced its `HEAD`; it is refused too.
