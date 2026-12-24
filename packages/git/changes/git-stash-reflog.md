### Fixed

- `stash('push')` writes the line of `.git/logs/refs/stash` as git does. Before, host git listed no stash of rifty, and with two or more of them its `git stash pop` or `drop` deleted the list of all the others. The next `stash()` call other than `clear` puts the lines written before right.
- A stash message in several lines is one entry of `stash('list')`, not one for each line.
