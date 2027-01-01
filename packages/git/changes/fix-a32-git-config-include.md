### Added

- `MakeGitOptions.home` and `pwd` (and the same on `GitFs`): HOME and PWD of the command, for `~/` in the paths `[include]` names and for `includeIf "gitdir:…"` through a link to the worktree. Optional: without `home` a `~/` path is a bad line and `gitdir:~/` matches nothing, as git 2.53 without HOME.

### Fixed

- Settings are read with the files `include.path` and `includeIf.<condition>.path` name (`gitdir:`, `gitdir/i:`, `onbranch:`, `hasconfig:remote.*.url:`), each in place of its directive, as git 2.53 reads them: `getConfig`, push (`branch.<name>.pushRemote`, `remote.pushDefault`), the commit author, upstreams, `listConfig` with its origins. Writes still go to `.git/config`. `branch` with `track`/`follow` and a switch over a submodule no longer refuse a config that includes a file; `submodule.recurse` from an included file counts.
