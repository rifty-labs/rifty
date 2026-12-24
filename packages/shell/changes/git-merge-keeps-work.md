### Fixed

- `git merge` no longer wipes uncommitted changes. It wrote every file of its result over the disk and the index and said nothing, even with `Already up to date.` Now `git merge`, `git cherry-pick` and `git pull` keep what is not in their way and refuse otherwise, with git's text and exit code.
- `git merge` removes the files the other branch deleted. Before, they stayed on the disk as untracked.
- `git pull <remote> <branch>` merges that branch into the current one. Before, it merged into the local branch of that name and switched to it, or failed without one. `git pull <url>` merges the remote's HEAD. `git pull <remote> <src>:<dst>` is refused as not implemented.
- `git merge`, `git cherry-pick` and `git pull` with a conflict say that nothing was started and which files conflict. Before, they advised to fix the conflicts and commit, and that commit lost the other branch's changes.
