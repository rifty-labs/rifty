### Fixed

- `git checkout -- <path>`, `git restore` and `git reset --hard` no longer write through a link that stands in the place of a directory: they changed the files it points to, tracked or not. They also replace a directory in the place of a file, and a file in the place of a directory.
- `git rm` no longer deletes another file through such a link: it refuses, as git does. Where a directory stands in the place of the file, it says so and changes nothing.
- `git rm` of a submodule refuses when a file or a link stands in its place, as git does. Before, `-f` deleted it.
- `git revert` refuses before its first write, not after the first file, takes the empty directories a removed file leaves, and replaces an ignored link in the place of a directory. It refuses where a later file stands in the place of a directory it brings back. Before, it deleted that file. It refuses a commit that adds, moves or removes a submodule (`git.revert.submodule`). Before, it left the submodule in the index and exited 0.
- `git restore --source <commit> <path>` deletes tracked files that the commit does not have, and leaves the index alone.
- `git restore -S -W <path>` that puts a file in the place of a directory deletes what is untracked in it, as git and `git checkout HEAD -- <path>` do. Before, it refused.
- `git restore a/`, `git checkout -- a/`, `git rm a/`, `git add a/` and `git reset -- a/` where `a` is a file no longer touch the file: such a name is a directory, also `.` in a directory that stands where git has a file.
- `git restore <path>` and `git checkout -- <path>` refuse a path with a conflict (`error: path 'a' is unmerged`). Before, they wrote the common ancestor over it.
