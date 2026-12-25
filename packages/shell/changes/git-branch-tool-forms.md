### Added

- `git branch -u`/`--set-upstream-to`, `-t`/`--track`, `--contains [<commit>]`, `--format` with `%(refname)` (`:short`, `:lstrip=N`, `:strip=N`) and `%(upstream)`. Other fields are refused by name.

### Fixed

- `git branch new HEAD` with `branch.autoSetupMerge=always` follows the current branch.
