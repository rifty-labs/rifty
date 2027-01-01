### Added

- `MakeGitOptions.home` and `pwd` (and the same on `GitFs`): HOME and PWD of the command, for `~/` in the paths `[include]` names and for `includeIf "gitdir:…"` through a link to the worktree. Optional: without `home` `gitdir:~/` matches nothing and a `~/` path is a bad line, as git 2.53 without HOME: each call that reads settings (`status`, `add`, `getConfig`, …) then rejects with the number of that line, where the include was passed over before. A caller whose user has a HOME passes it.

### Fixed

- Settings are read with the files `include.path` and `includeIf.<condition>.path` name (`gitdir:`, `gitdir/i:`, `onbranch:`, `hasconfig:remote.*.url:`), each in place of its directive, as git 2.53 reads them: `getConfig`, push (`branch.<name>.pushRemote`, `remote.pushDefault`), the commit author, upstreams, `listConfig` with its origins. Writes still go to `.git/config`. `branch` with `track`/`follow` and a switch over a submodule no longer refuse a config that includes a file; `submodule.recurse` from an included file counts.
