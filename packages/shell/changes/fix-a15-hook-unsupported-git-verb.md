### Added

- `git symbolic-ref [-q] [--short] <name>` and `git rev-list` (`A`, `^A`, `A..B`, `-n`, `--max-count`, `--grep`, `--count`), as git 2.53: a `pre-push` check on them stops the push as in git. Their other forms are refused by name.

### Fixed

- A verb git has and rifty lacks (`hash-object`, `cat-file`, `update-index` …) says it is not implemented in rifty, status 128, not `is not a git command`.
