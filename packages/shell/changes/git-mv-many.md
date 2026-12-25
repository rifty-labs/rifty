### Added

- `git mv` moves directories and several sources at once, and takes `-k`. Before, they were refused by name. Refused by name now: a move into or out of `.git` (`git.mv.into-git-dir`; a single file went there, and the next commit failed) and one over the directory of a conflict or below its name (`git.mv.over-conflict`).
