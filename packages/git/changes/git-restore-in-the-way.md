### Added

- `listNamed()`: the tracked paths as a pathspec takes them, a submodule with `/` at its end.
- `checkout({ op: 'restore' })` takes `worktreeOnly`, `removeMissing` with any `source`, and `cwd`; `reset` takes `cwd`. `source` may be `EMPTY_TREE`, now exported: what a commit without a parent began from.
- `checkout({ op: 'restore', keepUntracked: true })` refuses with `InTheWayError` where it would delete untracked or ignored content to make room, also what another process puts there meanwhile.

### Fixed

- A restore and a hard reset no longer write through a link that stands in the place of a directory: they changed the files it points to. The link goes, as in git.
- A restore and a hard reset replace a directory in the place of a file, and a file in the place of a directory. Before: `EISDIR`, `ENOTDIR` or `EEXIST` halfway.
- A restore no longer refuses an untracked file in a directory that a file replaces: git deletes it. `assertPortablePaths` hears of the file that comes back, not of what is in the directory: one with an installed `node_modules` is no longer refused.
- A pathspec with `/` at its end names a directory: `a/` no longer matches the file `a`.
- A restore of a path with a conflict throws `UnmergedPathsError`. Before, it wrote the common ancestor over the file.
- A restore gives a submodule its directory, also in the place of a file or a link.
- A restore from a commit that has a submodule in the place of tracked files leaves these files on the disk, edits too, as git does. Before, it deleted them.
- Every command that writes a commit's files tells `assertPortablePaths` of its submodules before the first write.
- A file is looked up right before it is deleted: a link another worker puts above it meanwhile is not followed. The same before each write, also of a stash: where one appears meanwhile, the command stops.
- A hard reset and a forced checkout tell `assertPortablePaths` of the links and files they delete to make directories: one over a link to `node_modules` is no longer refused.
