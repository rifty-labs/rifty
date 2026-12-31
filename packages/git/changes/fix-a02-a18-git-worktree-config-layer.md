### Fixed

- Settings are read in git's order: `.git/config`, then `.git/config.worktree` where `.git/config` turns on `extensions.worktreeConfig` beside a `core.repositoryformatversion`, then `-c`. `listConfig`, `getConfig`, push (`branch.<name>.pushRemote` and the rest), fetch, pull, branch upstreams and `submodule.recurse` all take that one reading; `listConfig` names the origin `file:.git/config.worktree`. A setting before the first header of `config.worktree` is in no section. A bad boolean for `extensions.worktreeConfig` stops every reading, as in git.
- `fetch` and `listRemotes` take the first of several urls of a remote, as git does, not the last. An empty one takes back those before it, for `push` and `pushurl` too.
