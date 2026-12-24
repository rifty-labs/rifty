### Added

- `git mv -v` and `-n`, `git clone -q`, `git --version`, `git -C <dir>` and `git --no-pager`.

### Changed

- `git tag`, `git mv` and `git clone` answer a wrong line with git's text and code.
- `git mv` no longer makes the directory it moves into: git refuses that.

### Fixed

- `git mv` leaves the unstaged edits of the file it moves unstaged. Before, it staged them.
- `git tag <name> <object>` takes `HEAD~1` and other revisions, and refuses names git refuses.
- `git clone --depth <n>` takes one branch and the tags of its commits. Before, it took the tip of every branch and every tag.
- `git fetch` and `git pull` leave `FETCH_HEAD`: `git checkout -b side FETCH_HEAD` after `git fetch origin side`.
- `git clone --single-branch` brings the tags of its history.
- `git clone` of an empty repository is on `main` and follows it; before, on `master`. Its first `git pull` brings the files; before, `Could not find …`. A failed clone leaves no directory behind, also where only the tags of `--depth 1` break off.
- `git mv` replaces a link to a directory, not a file behind it, and refuses a conflicted file.
- `git tag` refuses signing that `tag.gpgSign` or `tag.forceSignAnnotated` asks for (before, the tag was unsigned), an object that is not there and a name beside a taken one (`v` and `v/1`).
- `GIT_DIR`, `GIT_WORK_TREE` and `GIT_INDEX_FILE` that name another repository are refused by name. Before, `git` wrote to the one it found.
- `git pull <remote> <tag>` merges the commit of an annotated tag; before, it was refused as a conflict.
- `git fetch origin side` brings `side`, also where a branch of that name here follows another one, and only it.
- `git pull` on a branch without an upstream, or from a remote it does not follow, asks for a branch as git does, exit code 1. Before, it merged the remote's branch of the same name. In a clone of one branch it takes that branch.
- `git fetch <url>` and `git pull <url>` leave `origin/*` where it is, and work without a remote. Before, `origin/main` became the other repository's `main`.
- `git fetch -p origin side` and `git fetch -p <url>` delete no `origin/*`.
- `git fetch` and `git fetch -p` work where the server has deleted the branch the current one follows, and `-p` deletes its `origin/<name>`; `git pull` says so with git's text, exit code 1. Before, all three failed with `Could not find …`.
- `git fetch --prune-tags` brings the server's tags, and deletes only the ones it lacks and only with `-p`. Before, it deleted every tag.
- `git fetch` and `git pull` tell the server all that is here, so it sends only the rest.
- `git fetch` and `git pull` that break off fail, exit code 128, and the next one brings what was lost. Before, half a pack stayed, and every later command failed; or the answer was 0 and the history had a hole. No ref moves and no tag goes before all is here.
- A server's list of refs that breaks off fails `fetch`, `pull`, `clone`, `ls-remote` and `push`, exit code 128. Before, it was taken for the whole: `git fetch -p` deleted the `origin/<name>` in the rest and said 0.
- `git pull` where `branch.<name>.merge` is set and `branch.<name>.remote` is not asks for a branch, as git does; `git pull --prune-tags` is an unknown option, as to git. Before, they merged another branch and deleted tags.
- `git fetch -p` takes `dir` where `dir/x` was deleted. Before, `EISDIR`.
- `git fetch` and `git pull` go to the only remote, also if it is not `origin`.
