### Fixed

- `git reset <path>` and `git restore --staged` bring back a file that only HEAD has: `git rm --cached a; git reset -- .` left it out. `git reset <path>` prints the unstaged changes and takes a name git does not know as git does.
- `git rm` deletes the directories it empties.
- `git rm` refuses a file with staged changes unless forced, as git does. Before, `git add n; git rm n` deleted a file that was in no commit.
- `git reset` and `git restore --staged` put links and executables back with their mode, and `git reset` keeps submodules. Before, the next commit recorded a plain file, or no submodule.
- `git rm` settles a conflict: `git rm f` of an unmerged `f` was refused.
- `git rm -- <path>` takes what follows `--` as names: `git rm -- -f a` deleted an edited `a`.
- `git rm d/e` leaves the link in place when `d` became one, and refuses, unless forced, when a file stands behind it.
- Before the first commit `git reset` empties the index, and `git restore --staged` refuses: `fatal: could not resolve 'HEAD'`. Before, the first failed and the second dropped the staged file.
