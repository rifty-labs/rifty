### Fixed

- Stashes made in rifty are seen by host git: `git stash list` shows them, and `git stash pop` or `drop` keeps the others. In a repository with older stashes run any `git stash` command but `list` and `clear` in rifty first (`git stash create` changes nothing else), also before `git gc` on the host, which empties the old list.
- `git stash drop`, `clear`, `apply` and `pop` work after `git gc` on the host.
