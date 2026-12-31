### Fixed

- Settings are read in git's order: `.git/config`, then `.git/config.worktree` where `.git/config` turns on `extensions.worktreeConfig`, then `-c`. `listConfig`, `getConfig`, push (`branch.<name>.pushRemote` and the rest), fetch, pull and branch upstreams all take that one reading; `listConfig` names the origin `file:.git/config.worktree`. A setting before the first header of `config.worktree` is in no section. A bad boolean for `extensions.worktreeConfig` stops every reading, as in git.
