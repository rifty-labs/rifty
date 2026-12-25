### Fixed

- `git merge`, `git cherry-pick` and `git pull` no longer damage binary and latin1 files changed on both sides: their lines are merged by bytes, and a binary file is a conflict, as in git.
- `git merge` starts from the best common ancestor, so a change that was undone does not come back with an older branch.
- `git merge` stops where git stops when close lines repeat (imports, JSON lists). Before, a deleted line could come back or a moved one be there twice, with exit code 0.
- One new file with two modes is refused before anything is written. Before, it was merged with exit code 0.
- `git merge` takes tags, short commit ids and `side~1`, and works on a detached HEAD. `git pull <remote> <branch>` works right after `git init`.
- `git merge FETCH_HEAD` merges the branch the last fetch brought for it, as in git. Several of them, which the host's git can leave there, are refused by name.
- `git merge` of an annotated tag puts the tag's message in the merge commit, and so does `git pull` of one.
- The message of a merge into `main` or `master` has no `into main`, as in git.
