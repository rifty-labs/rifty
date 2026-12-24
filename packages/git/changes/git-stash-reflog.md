### Fixed

- `stash('push')` writes the line of `.git/logs/refs/stash` as git does. Before, host git listed no stash of rifty, and with two or more of them its `git stash pop` or `drop` deleted the list of all the others. The next `stash()` call other than `list` and `clear` puts the lines written before right.
- `stash('drop')` and `stash('pop')` of an older entry keep the list whole: before, host git took a dropped stash for `stash@{n}` or warned of a gap.
- After `git gc` on the host `stash('drop')` and `stash('clear')` left the stash in place without a word, and `apply` and `pop` found none.
- A stash message in several lines is one entry of `stash('list')`, not one for each line.
