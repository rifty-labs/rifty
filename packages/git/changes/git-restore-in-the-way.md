### Added

- `listNamed()`: the tracked paths as a pathspec takes them, a submodule with `/` at its end.
- `checkout({ op: 'restore' })` takes `worktreeOnly`, `removeMissing` with any `source`, and `cwd`; `reset` takes `cwd`.

### Fixed

- A restore and a hard reset no longer write through a link that stands in the place of a directory: they changed the files it points to. The link goes, as in git.
- A restore and a hard reset replace a directory in the place of a file, and a file in the place of a directory. Before: `EISDIR`, `ENOTDIR` or `EEXIST` halfway.
- A restore tells `assertPortablePaths` of every file and directory it deletes to make room, untracked ones too. It no longer refuses an untracked file in a directory that a file replaces: git deletes it.
- A pathspec with `/` at its end names a directory: `a/` no longer matches the file `a`.
- A restore of a path with a conflict throws `UnmergedPathsError`. Before, it wrote the common ancestor over the file.
- A restore gives a submodule its directory, also in the place of a file or a link.
- A hard reset and a forced checkout tell `assertPortablePaths` of the links and files they delete to make directories: one over a link to `node_modules` is no longer refused.
