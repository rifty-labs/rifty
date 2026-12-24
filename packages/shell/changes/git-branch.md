### Added

- `git branch <name> [<start>]`, `-f`, `-d`/`-D`, `-m`/`-M`, `--show-current`, `-r`, `-a`, `-v`/`-vv`, `--list <pattern>`, `-q`, `--no-color`, `--no-column`, `--sort=refname`. Other options are refused by name.
- `branch.autoSetupMerge=always` is followed for a start point that is a local branch.

### Fixed

- `git checkout -b <name> <start>` refuses a start that names both a local and a remote branch or a tag, as git does.
- `git checkout -b <name> origin` follows the branch `origin/HEAD` names.
