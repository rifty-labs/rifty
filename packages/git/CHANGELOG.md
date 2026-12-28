# Changelog

## [Unreleased]

- Read command settings without changing repository configuration. Pair staged renames, including edited files, before selecting names.
### Fixed

- Read the repository’s `http.corsProxy` before realm defaults when `corsProxy` is omitted. Clone reads it too, and saves the `corsProxy` it was given without its login, not the realm’s.
- Refuse logins in both URLs before the first request. The proxy and repository share one `Authorization` header. A login from `onAuth` is refused when the proxy has one.
- A proxy address that cannot be read is refused without showing it, one without `https://` too. A `/` at its end changes nothing. `%` and `\` in its login are escaped.
- **Breaking, for embedders:** `git` no longer sends the cookies of the page's user, to a `corsProxy` on the page's own origin either. A proxy behind the site's login no longer answers: git takes its 401 for the server's and gives the proxy the login of the repository's address, and a login page or a redirect ends the command. Put the proxy outside the page's login; a token in the path of its address works, but the program can read it in `.git/config`.
- The login of an address goes to a proxy on the page's own origin after a 401 too, as from git; a refused one no longer opens the browser's login window.
- Internal: the page's origin and the host's `__RIFTY_GIT_CORS_PROXY__` are read past a program's Node globals (ADR-0675).
### Fixed

- The counted lines of `commit`, `diff` and `changedFiles` are git's: those of git's patch, not the fewest. After an `npm install` that changed a `package-lock.json` in many places `git commit` said `907 insertions(+), 1 deletion(-)`, git `4708 insertions(+), 3802 deletions(-)`.
### Added

- `status({ ignored: true })` lists the ignored files too.
### Added

- `changedFiles` lists what differs between two commits, with modes and counted lines; `diff` gives counted lines, and sizes of binary files. `mergeBase` names the commit `a...b` starts from.
### Added

- `log` takes several revisions (`a..b`, `a...b`, `^a`) and paths, `skip`, `firstParent` and `merges`; a range is written `a..b` in `ref`. `refs` lists every ref with its commit, `shortIds` shortens names as git does.

### Changed

- A step of `main~300` no longer reads the pack again.
- `@` is `HEAD`.
- `log` and `show` give the message of a commit as it is stored: its CRs, its newlines at the end, its `encoding`.
### Fixed

- `diff` of a long file takes memory by its length, not by lines × lines: with a `package-lock.json` of 30,000 lines 115 MB and 0.05 s, before 7.6 GB and 6.7 s.
- `diff` shows the hunks of `git diff --no-indent-heuristic`: a block that could stand in several places is where git leaves it, and a long file changed in many places has git's changes, not the fewest.
### Added

- `pull` reads `pull.ff`, `branch.<name>.rebase` and `pull.rebase`, and takes `fastForward` and `rebase`; `merge` reads `merge.ff`.
- `MergeStoppedError`: git ends the command here whatever the files are; `reason` says why.

### Changed

- `merge` takes `fastForward: 'allow' | 'never' | 'only'` in place of `fastForwardOnly`.
- `pull` of a diverged branch without a setting, `rebase` or `fastForward` throws `MergeStoppedError`, as git refuses it. Before, it merged.
- A `pull` that needs a rebase throws `NotImplementedError('git.pull.rebase')`. Before, it merged.
- `cherryPick` of a change that is already there throws `MergeStoppedError`. Before, it made an empty commit.

### Changed

- `move()` takes a list of `[from, to]` pairs and writes the index once.

### Fixed

- `move()` keeps the `assume-unchanged` mark of an entry.
- `status` and `add` pass over a path socket in the worktree, as git does; `add -A` failed on it.
### Fixed

- `fetch()` throws `CheckedOutBranchError` where a remote's `fetch` setting (`+refs/heads/*:refs/heads/*`) would put a branch of the server where HEAD is; it moved the branch, and its own commits were in no ref. `pull()` throws `NotImplementedError('git.pull.into-current-branch')` there: git moves the files too.
### Fixed

- `addRemote()` and `clone()` write `.git/config` as git does. A `"` in a remote's name or url, or in the name of a cloned branch, made the config unreadable. A name git refuses is refused.
- isomorphic-git is given its settings in a form it reads: `core.filemode`, also as a number, remotes and `branch.*` count under a header with a comment, beside a tab, and in values that go on over two lines.
- `clone()` of a repository whose HEAD is a commit, not a branch, stands on that commit; it failed.
- `clone()` into a directory with an empty `.git` writes `core.ignorecase = false`.
- `deleteRemote()` of a remote that is not there or stands under a header git does not remove (`[Remote "o"]`), and `addRemote()` of one that is there, throw `RemoteError`.
- `listRemotes()` lists remotes by name, one without a url too.
- `stash('push')` keeps a `\` in `user.name`; it was doubled.
- What writes `.git/config` keeps every byte of the other lines, also where the file is not UTF-8 or starts with a BOM.
- `setConfig()` of a key with several values throws `SeveralValuesError`; it replaced the last.
- `clone()` into a directory whose `.git` has an index is refused; it deleted the files the index named.

### Added

- `stash()` takes the author of its commits as its last argument.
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
### Added

- `branch({ op: 'follow', name, upstream })` sets what a branch follows, `track` does it for a new one. `branches(which)` takes `contains` (commits, any of which a branch has) and `follows`; an entry has its full `ref` and git's `short` name. `MissingUpstreamError`: the branch to follow is not there.

### Fixed

- `<rev>~<n>` in a packed repository does not read the index of the pack again at each step.
- A start point that two remotes fetch into one ref is refused as ambiguous, as git does, not taken for the first of them.
- A branch whose file under `.git/refs/heads` is a link is not made, forced or renamed to through the link: `NotImplementedError('git.refs.link')`, and nothing changes. So is a rename where a reflog is a link.
- A replacement fetched to `refs/replace/origin/<oid>` is seen: deleting a merged branch, `-vv` and leaving a detached HEAD refuse `git.history` there, as they do for `refs/replace/<oid>`.
### Added

- `nextCommit()` puts a commit together, for some paths too, and leaves index and refs alone; `makeCommit()` makes it; `commitStat()` counts the lines a commit changed. `pull()` takes a `committer`.
- `parseDate()` reads a date as git does in `GIT_AUTHOR_DATE`; it throws `DateFormatError`. `cleanIdent()` tidies a name and an address as git does; it throws `IdentError` for an empty name.

### Changed

- `GitFs` has a `rename`.

### Fixed

- `init()` and `clone()` write `core.filemode = true`: git and rifty see `chmod +x` in a repository rifty made.
### Changed

- `cherryPick` requires `committer`.
- `merge` takes any revision, not only a branch, and works on a detached or unborn HEAD.

### Fixed

- `merge`, `cherryPick` and `pull` compute the merged files themselves instead of isomorphic-git's merge. Before, a file changed on both sides was read as UTF-8, so binary and latin1 files were damaged, with no error.
- The merge starts from the best common ancestor. Before, it took the nearest one: after merges of older branches an undone change could come back.
- One new file with two modes throws `NotImplementedError('git.<verb>.conflict')`. Before, it was merged with no error.
- Lines are paired as git pairs them. Before, a merge could go through where git stops, bring a deleted line back or double a moved one.
- Two best common ancestors are merged first, as in git. If they conflict, or there are more, `NotImplementedError('git.<verb>.criss-cross')`.
- In a shallow clone the last commits have no parents, as in git, for `merge`, `cherryPick`, `show` and `side~1`. Before, a cherry-pick of one could leave files out.
- A name in a revision is the ref git takes. Before, a broken ref stopped the search, the target of a symbolic one was looked up as a short name, and one that leads to itself never ended.
### Changed

- Breaking: `push()` takes an address and refspecs, and answers with what became of each ref. `pushTarget()` answers where `git push` goes by the configuration.

### Fixed

- `lsRemote({ forPush: true })` works over HTTP against a repository without refs.
### Added

- `move()` renames an entry of the index in one write.

### Changed

- `createTag()` answers whether it tagged a tag, resolves revisions and throws `TagRefusal`, also for an object that is not there and a name another tag blocks.
- `clone()` answers whether the repository is empty; such a clone is on `main`, not on `master`.

### Fixed

- `clone({ singleBranch: true })` brings the tags of the commits it has, and the clone follows that branch alone: `fetch()` and `pull()` stay with it.
- `fetch()` and `pull()` write `FETCH_HEAD`, and revisions resolve it. `pull()` works on a branch without a commit.
- `fetch({ url })` and `pull({ url })` move no `refs/remotes/`, and need no remote. Before, another repository's branch became `origin/<name>`.
- `fetch({ prune: true })` with a branch named deletes no other `refs/remotes/`.
- A `clone()` that fails leaves no `.git` it made, and with one branch it writes the files last.
- `fetch({ pruneTags: true })` brings the server's tags; with `prune` it deletes those the server lacks. Before, it deleted all.
- `fetch()`, `pull()`, `clone()`, `lsRemote()` and `push()` reject where the server's list of refs breaks off. Before, they took what came for all of it.
### Changed

- `init()` takes the name of the first branch and answers `{ fresh, gitdir }`: whether there was no repository yet, and where it is.

### Fixed

- An index of version 3 (a sparse checkout, `skip-worktree`, `git add -N`) or 4 is refused by name again, `git.index.version-3`. isomorphic-git 1.45 reads version 3 without its flags, and a commit deleted the files left out of the disk.
- `git branch -vv` and `git branch -d` read an upstream in `.git/config.worktree` where `extensions.worktreeConfig` is on, as git does. Before, they passed over it.
### Changed

- The matching of `.gitignore` and `.git/info/exclude` rules is rewritten from observed behaviour and checked against `git check-ignore`. Answers are the same; large trees and long rule files are matched several times faster.
### Changed

- What stands in the way of a file a switch of branches writes or removes is found by code rewritten from observed behaviour and checked against recorded answers of live git.

### Fixed

- A switch refused for a changed file in a directory that becomes a file no longer names the caller's directory as well: git gives one reason.
- An empty `.git` directory in a directory that becomes a file no longer refuses the switch, as in git.
- With `submodule.recurse`, a switch that puts a file in the place of a submodule with files, or of a directory over it, is refused by name (exit 128): it deleted changes in the submodule, where git refuses.
### Added

- `AuthenticationFailedError`: the server refused the login of the address. Its message is git's and holds no login.

### Fixed

- The login of an `https://name:password@host/…` address goes to the server only after a 401, as from git; to the page's own origin at once, as before, or the browser would open its login window. An outdated one no longer stops the reading of a public repository.
### Fixed

- `init()` where `.git` is a file leaves the repository it names as it is. In a linked worktree it replaced `HEAD`. Where the file names a directory without `HEAD` it throws `ENOENT`; before, a repository was written there.
### Changed

- `statusSkips` is also `true` for an ignored path that only HEAD has.

### Added

- `ignored` tells which of the given paths the ignore rules cover.

### Fixed

- `status` and `add` read ignore rules as git does: a file inside an ignored directory stays ignored whatever a `.gitignore` there says, and a rule such as `!keep.log/` brings a directory back.
- `status` no longer lists an ignored file as untracked beside its staged deletion.
- `add` of a missing path that rules cover fails, as for any other missing path. Before, it did nothing without `force`.
- `add` of a directory that is gone stages its deletion. Before, it failed.
- `add` of a file inside a directory the index still has as a file replaces that entry. Before, the new file could be left out.
- `status` and `add` see the files that stand in the place of a submodule taken out of the index. Before, they were left out.
- `add` of a directory reads and writes the index once per 100 files or 1 MB, and takes a list of paths. Before, it did so for each file: 1000 files took 3 s.
- `status` and `add` refuse a `core.ignorecase` that is neither a word for true or false nor `0` or `1` (`+1`, `1k`, which git takes) with `NotImplementedError`. Before, they ignored it.
### Added

- `log` takes `not`: the commits `ref` reaches and `not` does not (`<not>..<ref>`). `filepath` can be a directory.

### Fixed

- `log` gives each commit once and in git's order. Before, a commit two branches come from was given twice where commits have the same second or a clock was behind.
- `log` of a file follows parents, as git does, and lists the history of a file that is gone. Before, it compared neighbours by date, so after a merge commits were missing or did not touch the file, and a file missing from the first commit was an error.
### Added

- `withoutLogins` cuts the name and the password of the given addresses out of a text.

### Fixed

- `pull()` no longer writes the name and the password of an `https://user:password@host/…` address into the merge commit's message. It also leaves out the `.git` at its end, and `branch 'HEAD' of`, as git does.
- Errors of `clone`, `fetch`, `pull`, `push` and `lsRemote` no longer show the name and the password of the address they are given, of the repository's remotes and of the CORS proxy.
- An address with its scheme in capitals (`HTTP://…`) is refused, as git refuses it. Before, `lsRemote` sent its name and password to the CORS proxy as a part of the path.
- A line of `.git/config` that git cannot read is refused by its number, not by its text: it may be an address with a password.
- `addRemote` and `clone` write an address with a `"` or a `\` as git does. Before, git could not read the config after that.
### Added

- `unmergedPaths` lists what a conflict left in the index.

### Changed

- `unstage` takes a list of pathspecs: a directory names what is in it. A callback hears of one that names nothing.

### Fixed

- `unstage` brings back a file that only HEAD has.
- `reset`, `unstage` and a restore of index and worktree put links and executables back with their mode. Before, the index had them as plain files where the disk had other content, and the next commit recorded that.
- `reset` and `unstage` keep a submodule in the index. Before, `reset` dropped it and the next commit deleted it.
### Changed

- `isomorphic-git` `^1.45.16`. 1.38.5 held a fragment under LGPL-3.0-or-later (`@zenfs/core/path`); upstream replaced it in 1.44.16.
- `clone` into a directory whose `.git` has any ref, or is a file, refuses, as git does ("already exists and is not an empty directory"), before any request or write. It used to fetch and then check out the old local branch. If you called `clone` over a repository to update it, call `fetch` or `pull`, or remove the directory first.
- A login in an address is read as git reads it: `%40` is sent as `@`, a `:` in the password stays, a `\` is a part of it.
- A bare `?` or `#` in the login of an address is refused, also in that of a configured remote: write `%3F`, `%23`. git finds no host in such an address, or the one before the sign; before, a configured remote with one was asked.
- An `http:` address without its two slashes (`http:/host/x`) is refused by `clone` and `lsRemote`; git takes it for ssh.

### Fixed

- A storage error met by what a failed operation left running no longer fails the next operation, and what is left starts no more writes. With `isomorphic-git` 1.45, which `^1.38.5` already installs, `diff` of two commits followed by `status` was enough.
- A failed `clone` removes the `.git` it made, with or without `assertPortablePaths`.
- `merge <annotated tag>` works.
- `merge` no longer brings back a change that was merged and then undone, after a merge of an older branch.
### Changed

- The walk that finds commits a switch leaves behind, and how far a branch is ahead and behind, is rewritten from observed behaviour and checked against recorded answers of live git.

### Fixed

- `git branch -vv` and `git branch -d` count exactly whatever the dates of the commits are, and refuse, as git does, when a commit they need is lost.
- `git checkout` away from a detached HEAD no longer lists commits a branch still has unless a commit is dated over a week later than one made after it; git may after any clock set back.
- `git branch -d`, the counts of `-v` and `-vv` and leaving a detached HEAD go by a history rifty reads as git does, or are refused (exit 128, nothing changes): where a commit they read has a `git replace` ref, with `info/grafts`, `commondir`, or a `packed-refs` or `.git/shallow` not in git's own form. Before, `-d` could delete an unmerged branch there.
- `git branch -vv` and `-d` compare a branch whose upstream is an annotated tag with the commit under the tag.
### Fixed

- `stash('push')` writes the line of `.git/logs/refs/stash` as git does. Before, host git listed no stash of rifty, and with two or more of them its `git stash pop` or `drop` deleted the list of all the others. The next `stash()` call other than `list` and `clear` puts the lines written before right; `git gc` on the host before it empties the list.
- `stash('drop')` and `stash('pop')` of an older entry keep the list whole: before, host git took a dropped stash for `stash@{n}` or warned of a gap.
- After `git gc` on the host `stash('drop')` and `stash('clear')` left the stash in place without a word, and `apply` and `pop` found none.
- Off a branch the message of a stash says `(no branch)`, as in git.
- A stash message in several lines is one entry of `stash('list')`, not one for each line.
### Fixed

- A branch or tag whose name reads as a short object id (`2026`, `cafe`) is found by its name, as in git; a short id is accepted in capitals.
### Changed

- `pull`: `ref` is the remote's branch to merge into the current one, not a local one.
- `merge`, `cherryPick` and `pull` take `cwd`; `MergeRefusedError` is what they throw where they would lose uncommitted work.

### Fixed

- `merge`, `cherryPick` and `pull` no longer lose uncommitted work. Before, `merge` wrote every file of its result over the disk and the index, also when there was nothing to merge.
- `merge` removes the files the other branch deleted.
- A `pull` that is refused leaves the branch where it was. Before, the branch had already moved.
- `pull` of another branch merges it into the current one. Before, it merged into the local branch of that name and switched to it.
- A conflict in `merge`, `cherryPick` or `pull` throws `NotImplementedError('git.<verb>.conflict')` that names the files and says nothing was started. Before, the error advised to fix the conflicts and commit, and that commit lost the other branch's changes.
### Fixed

- `push()` without a `remoteRef` sends a branch to the branch of the same name. Before, one that follows `origin/main` was written into `main` on the server. Without a `ref` it follows `push.default`, and throws `PushRefusal` where git refuses; without a `remote` it takes the one git takes, not always `origin`.
- `push()` answers the refs it wrote on the server.
### Fixed

- `stash('pop')` and `stash('apply')` no longer overwrite an untracked file git keeps. Ignore rules such as `[!g]one`, `[^g]one`, or `?` beside a name with a non-ASCII letter were read as covering it; `stash` now reads the rules as git does.
- `stash('pop')` and `stash('apply')` read `core.ignorecase` as git does when the key is written `ignoreCase` or a tab stands beside its value: `false` was taken for `true`, `true` for `false`, and a file git keeps was overwritten. A value rifty cannot read is refused.
- `clone()` writes `core.ignorecase = false`, as `init()` does, not `true`: in a clone, `stash('pop')` took the rule `TODO` for a file `todo` and overwrote it.
- `setConfig()` writes `.git/config` as git does. A `\`, `"`, newline, tab or outer blank in a value is escaped: a `\` at the end of a value joined the next line to it, a second line was lost. A key with a digit (`alias.l1`) was not written at all. A key whose line had a tab before `=` or went on over two lines kept its old value. An invalid key is refused.
- `getConfig()` returns the text as written (`yes`, not `true`) and refuses a config with a line git cannot read (an unknown escape such as `\d` is kept as written).
- `deleteRemote()` deletes the remote's own sections only. A section below it with a comment beside its header (`[core] # mine`) went with it, and so did `core.ignorecase`.
### Added

- `branch(input)` makes or renames a branch, or deletes several; `branches(which)` lists local and remote branches, with `verbose` also the subject and how far each is from its upstream. `BranchRefusal`: why a branch cannot take its new name.

### Fixed

- The subject of a commit left behind is its whole first paragraph, as in git, not the first line.
### Added

- `guessRemoteBranch(name)`: the start point `git checkout <name>` takes from the one remote that has the branch. The result of a switch adds `left`: a detached HEAD that moved, with the commits nothing else names.

### Fixed

- A branch or tag named like a short commit id (`1234`, `cafe`) is found before the commit.
### Changed

- `checkout({ op: 'switch' })` takes `create: 'reset'` (`-B`), `detach` and `cwd`; the result adds `reset`, `upstream` and `kept`, and `oid` is `undefined` on an unborn branch. `CheckoutConflictError` carries `refusals` (reason and files) instead of `files`.

### Fixed

- A switch no longer loses staged changes. Before, a staged edit was overwritten and a newly added file deleted without a word. Where git itself drops staged files (their directory becomes a file), the switch is refused.
- An untracked file is never overwritten or deleted without `force`, ignored or not. git overwrites ignored ones; the refusal stays until every shell command leaves the index as git does.
- `force` never deletes a file where a submodule goes away, and is refused with `CallerDirectoryError` when the caller's directory is a file in the index or the target.
- A new branch with a start point gets the start point's files. Before, only the branch moved, and the next commit recorded the old files.
- A switch between commits where a file became a directory, or a directory a file, no longer stops halfway.
- Take `@riftydev/vfs` values from `/internal`, which links no OPFS code: a no-COI owner without OPFS storage requests none.
- Stash preserves executable bits, symlinks and tracked changes under ignored paths. Push publishes both saved trees before resetting the worktree. Apply and pop check for collisions before writing.
- Git awaits the host’s worktree path checks before writing, including after a pull fetches its target.
- Combined staged and worktree restore checks removals and replacements together. It refuses to delete untracked entries when restoring a file over a directory.
- Ignore rules no longer hide tracked edits from worktree diffs, staging or checkout from a tree. Recursive add keeps ignored untracked siblings out of the index.
- Git ignores rules from symlinked `.gitignore` files and reads `info/exclude` through relative and absolute `gitdir:` files during status.
- Git status shares ignore reads and file type probes within one refresh, including missing ignore files. Each refresh reads the worktree anew.
- The `@riftydev/git` http plugin sends an `https:` URL through `node:https` (as a Node client does), so it takes `https.globalAgent`; previously both schemes went through `node:http`.
- `Git.statusSkips(path)` returns true only for a canonical repo-relative path that `status()` provably prunes. A linked `.git` or `gitdir:` file returns false.
- `vfsToGitFs` takes a namespace `FsSync` view: `git add` records `100755` (owner x) and links as `120000` (blob = target); checkout, `restore` and `reset --hard` recreate links and the x bit — a file over a file in place (x bit by chmod), a link entry or a file where a link stands unlinked first (never written through). **Breaking:** a plain async `Vfs` is no longer accepted (it staged every file `100644` and checked out without the x bit or links); pass its `FsSync` view.
- A link inside the worktree is a leaf to the status/walk (git: `?? dlink`, not `dlink/f`); a `dir` reached through a link is walked as a cwd.
- Tests: `read-failure-identity.fault.test.ts`'s abandoned parallel read asserts the diff's rejection is `failureA` exactly (the sibling's is gated until the next operation).
- Manifest `repository`, `homepage` and `bugs` name `rifty-labs/rifty` (the repository moved there on 2026-12-06); npm provenance compares `repository` with the publishing repository.

### Fixed

- `makeGit` operations serialize per instance with exact failure attribution
  (never a concurrent sibling's error by timing); the latch keeps
  `undefined`/`null` rejection identity (first failure wins) and fail-stops all
  four mutating verbs; the fs wrap delegates verb-by-verb so prototype-backed
  `GitFs` implementations stay valid; the clone gitdir probe classifies only
  proven absence — a storage failure there can no longer arm the destructive
  clone-failure cleanup (ADR-0357 Corrections).

- Every `makeGit` operation now carries the exact storage read failure instead
  of isomorphic-git's absence collapse: non-absence `readFile`/`readdir`
  rejections rethrow as-is (even after an internally swallowed "success") and
  fail-stop the operation's remaining writes, so an unreadable ref can no
  longer orphan history or fake an unborn branch; `isGitNotFound` exported as
  the now-trustworthy absence classifier (ADR-0357).

- Status classification now covers the complete reachable isomorphic-git
  matrix as a closed typed domain. Staged deletion followed by same-path
  recreation (`110`/`120`) preserves both real porcelain rows (`D ` and `??`),
  while an unknown future matrix code becomes an explicit per-path gap without
  erasing supported siblings; strict consumers use one preflight adapter to
  loud-throw before acting (ADR-0284). A generated Git 2.50.1 oracle now
  freezes all 15 HEAD/index/worktree relations and replays the same state setups
  through the package classifier.
- `status()` no longer refreshes or rewrites `.git/index`; unchanged working
  bytes remain a read-only query even when host stat metadata changed.
- **Git worktree mutations publish one complete path plan before applying bytes.** `makeGit({ assertPortablePaths })` now preflights hard reset, restore, branch switch, merge, cherry-pick, stash push/apply/pop, clone checkout, and pull checkout; a host rejection leaves ordinary paths untouched. Network clone/pull split fetch from checkout so fetched trees are known before policy runs. Guards: `worktree-preflight.test.ts`, `network.integration.test.ts`.
- **Annotated tag commit-ish peeling is now commit-safe.** `resolveRevision`, `reset`, checkout detach/start-points, and commit reads peel annotated tags to commits before parent walks or ref writes; annotated tags that target non-commit objects are rejected before HEAD can be corrupted. Guards: `revspec-show-log.test.ts`, `checkout.test.ts`.
- **fs-adapter `readFile` honors the STRING encoding form (`'utf8'`), not just `{ encoding: 'utf8' }` — `.gitignore` is now actually honored.** isomorphic-git's ignore manager reads `.gitignore` via `fs.readFile(path, 'utf8')`; the adapter previously returned raw bytes for that call, so ignore rules never parsed and ignored files (`node_modules`, build output, `*.log`) leaked into `git status`, `git add .`, and `isIgnored`. Now excluded. Guard: `gitignore.test.ts` (RED-checked).
- **`diff()` detects binary content** (NUL-byte heuristic) and emits a `binary: true` marker (rendered as git's `Binary files … differ`) instead of a lossy UTF-8 line-diff of mojibake. Guard: `diff.test.ts`.
- **fs-adapter `ino` is derived from mtime — same-size content edits are no longer silently trusted as unchanged.** isomorphic-git's `compareStats` compares mtime only at second granularity but `ino` exactly; deriving `ino` from the full-precision (strictly-monotonic) VFS mtime makes a sub-second, same-byte-length edit visible to `git status`/`diff` (was a silent-data-loss Fidelity bug — ADR-0167). Guards: `same-size-edit-fidelity.test.ts` + `@riftydev/vfs` `mtime-monotonic.test.ts`.
- **`fetch`/`pull` accept a `remote` name** (`FetchArgs`/`PullArgs` gain `remote?`), so the shell's `git fetch origin` / `git pull origin main` resolve the remote from config instead of mistaking the name for a URL transport.
- **Hard-ceil audit fixes for tree selection and object display.** `diff()` now supports staged diffs against an explicit base (including unborn HEAD = empty tree) and one-ref worktree diffs; `reset --hard` removes tracked worktree paths absent from the target tree; `show(<commit>)` carries the commit patch (root commit vs empty tree, otherwise first parent) instead of only the summary. Guards: `git-cli.test.ts` RED→GREEN.
- **Review hard-ceil fixes for diff/revspec/log/show fidelity.** `diff()` no longer applies checkout-style pathspec errors (missing pathspec → empty diff; trailing-slash directory pathspecs match), and `diff HEAD` treats index-removed files as deleted even if the bytes remain untracked on disk. Unsupported reflog/peel revspecs now throw directed `NotImplementedError`s; `log({ depth: 0 })` returns no commits; `show('REV:path')` reports the selected blob oid, not the containing commit/tree oid. Guards: `diff.test.ts`, `revspec-show-log.test.ts`, `git-cli.test.ts`.
- **Revspec `^0` fidelity.** `resolveRevision('HEAD^0')` now resolves to the current commit instead of looking for parent `-1`, so shell porcelain can use `HEAD^0` anywhere parent arithmetic is supported. Guard: `revspec-show-log.test.ts`.
- **Network arg surface widened to the isomorphic-git-supported ref/tag subset.** `CloneArgs` gains `noTags`; `FetchArgs`/`PullArgs` gain `remoteRef` and prune fields; `FetchArgs` gains `tags`; `PushArgs` gains `remoteRef` and `delete`. The shell uses these to support single refspecs and tag/prune flags without exposing unsupported multi/wildcard refspecs as fake successes.
- **Restore recreates missing parent directories.** `checkout({ op:'restore' })` now creates parent dirs before writing blobs restored from either the index or a tree-ish, so tracked nested paths recover after their directory was removed instead of surfacing VFS `ENOENT`. Guards: `checkout.test.ts`.
- **Facade force-add and annotated-tag fidelity.** `add(filepath, { force:true })` now forwards to isomorphic-git's force path so ignored explicit files can be staged when porcelain asks for `-f`; annotated tags without a message now loud-throw `git.tag.editor` instead of fabricating the tag name as message. Guards: `git-cli.test.ts`.

### Added

- `show(':path')` now returns the staged index blob for SCM Index diffs,
  matching git's index revspec instead of forcing every UI diff through HEAD or
  the worktree.
- `porcelainStatusLines(code)`: shared statusMatrix → ordered porcelain-row
  classifier for shell
  `git status --porcelain` and playground SCM status projections, keeping the
  rifty-git status labels on one public facade. It covers every reachable
  matrix state, including multi-row `110`/`120`, instead of dropping a raw
  3-character code into consumers.
- `commitRefusal(git)` + `EMPTY_COMMIT_MESSAGE_ERROR`: the empty/no-op commit
  refusal classifier hoisted from the shell builtin so shell `git commit` and the
  playground SCM owner RPC refuse identically (ADR-0184).
- **Git porcelain hard-ceil expansion.** `makeGit()` now exposes parent revspec
  resolution (`HEAD~n`, `^`), tree-selecting `diff()` modes (unstaged, staged,
  HEAD↔worktree, ref↔ref), `reset` soft/mixed/hard, `show`, tag CRUD, remote
  CRUD + ls-remote, merge, cherry-pick, stash, plus typed result/input surfaces.
  Reset rebuilds index/worktree from real tree objects; merge materializes the
  merged HEAD back into the VFS. Shell coverage exercises the public facade over
  a real Memory VFS.
- `makeGit().commit({amend})` + `getConfig`/`setConfig`/`unstage`: facade primitives for the shell's `commit --amend`, `git config`, and `git restore --staged`/`reset <file>`. `commit({amend:true})` replaces HEAD (parent preserved, oid changes, log length unchanged) via isomorphic-git `amend`. `getConfig(path)`/`setConfig(path,value)` read/write local `.git/config` (unset → undefined). `unstage(filepath)` moves the index stage 2→0 (`resetIndex`), HEAD untouched. `amend?` added to the exported `CommitArgs`. Proven over a real `MemoryVfs` (`config-amend.test.ts`).
- `pathspecMatch(path, spec)` exported: the module-level pathspec predicate (exact or `<spec>/…` dir-prefix) is now public, so the shell's `git checkout` reuses git's own rule instead of re-inlining it.
- `makeGit().checkout(input)` + `listFiles()`: facade primitives for `git checkout`. Discriminated `CheckoutInput` → structured `CheckoutResult` (the shell renders byte-exact git text from it). `op:'switch'` switches branch / detaches HEAD on a raw oid (native detached HEAD — `currentBranch()` undefined, `HEAD` holds the oid), creates `-b` branches (pre-checked → `BranchExistsError`, never iso-git's), reports `alreadyOn`/`created`/`detached` + `previousRef` + `headSubject`; a conflicting switch is caught and rethrown as rifty's `CheckoutConflictError(files)`. `op:'restore'` restores worktree paths from the INDEX (no iso-git primitive — `walk(STAGE)` over matched BLOBs, so a directory pathspec descends and restores each child → write worktree, HEAD/index untouched) or from a tree-ish `source` (`resolveRef` the SYMBOLIC source — branch/tag/HEAD, not just a raw sha — then `readBlob` → write → `add`, syncing the index). Multi-pathspec restore is ALL-OR-NOTHING: any unmatched pathspec throws `PathspecError` BEFORE writing anything (real git). New typed git USER errors `CheckoutConflictError`/`BranchExistsError`/`PathspecError` (normal git failures, NOT NotImplementedError ceilings) + types `CheckoutInput`/`CheckoutResult`. State conformance proven over a real `MemoryVfs` (`checkout.test.ts`).
- Initial `@riftydev/git`: git capability over the VFS (isomorphic-git).
- `vfsToGitFs` adapter: exposes a rifty `Vfs` as isomorphic-git's `fs.promises` API — byte/utf8 round-trips, name-listing `readdir`, synthesised POSIX `stat`/`lstat` (fixed `100644`/`040755` modes, per-path stable `ino`), `ENOENT` on missing paths, and symlink-less loud-throws (`readlink`→`ENOENT`, `symlink`→`EPERM`, `chmod` no-op).
- `makeGit({ fs, dir, http?, corsProxy?, onAuth? })` facade: typed LOCAL porcelain over isomorphic-git — `init` (defaultBranch `main`), `add`/`remove`, `status` (head/workdir/stage matrix code), `commit` (committer defaults to author), `log`, `currentBranch`, `listBranches`, `resolveRef`, `hashBlob`. Proven init→add→commit→log round-trip over a real `MemoryVfs`.
- NETWORK verbs `clone`/`fetch`/`pull`/`push` wired to isomorphic-git over smart-HTTP via `riftyGitHttp()` + the D-004 CORS proxy (`getGitCorsProxyUrl()`), with an `onAuth` credential bridge. Transport boundary is LOUD (`errors.ts`): non-smart-HTTP schemes throw `NotImplementedError('git.transport.<scheme>')` — `ssh`/`git` and scp-like `git@host:path` (browser ceiling: no raw TCP/SSH), `ftp:`/any other → unsupported. Browser-only proactive CORS guard: a cross-origin smart-HTTP target with no proxy throws `git.cors` before any request (INERT in Node — no `globalThis.location` — so real integration tests proceed). Underlying isomorphic-git network errors are mapped (`mapGitNetworkError`) and rethrown, never swallowed (push-from-shallow gets a directed message). New args/types `CloneArgs`/`FetchArgs`/`PullArgs`/`PushArgs`/`GitAuthProvider`/`GitHttp`. Transport + CORS loud-throws proven over a real `MemoryVfs` (guards fire before the network — no server).
- `diff()`: the UNSTAGED delta — index (`STAGE`) vs working dir, like bare `git diff` — via isomorphic-git `walk()` (`STAGE()` vs `WORKDIR()`). Classifies `modify`/`delete`, emits structured `DiffEntry[]` (`filepath`, `change`, unified `DiffHunk[]`). UNTRACKED and `.gitignore`-ignored files are NOT shown (absent from the index — real `git diff` never shows them; ignored dirs are pruned via `isIgnored` so a huge `node_modules` is not walked). Real LCS line diff (`lineDiff`, own module) with 3-line context, not git-diff byte-exact text (presentation lands later). Proven over a real `MemoryVfs`.
- Frozen golden fixtures `fixtures/*.porcelain` + `fixtures/log-oneline.txt` (ADR-0093): real git 2.50.1 `status --porcelain` (untracked / staged / mixed) + `log --oneline` output, captured once by `tools/git-fixtures/generate.mjs` (fixed identity+dates, `LC_ALL=C`, branch `main`), provenance-headed. Byte-asserted by `@riftydev/shell`'s `git-fixtures.test.ts`; tests never spawn git — regeneration is a deliberate manual act.
- `getGitCorsProxyUrl()`: D-004 (ADR-0028) tiered env-config for the git CORS-proxy URL — bootstrap global → Vite `import.meta.env` → `process.env.RIFTY_GIT_CORS_PROXY` → `''` (no proxy configured). Never a hardcoded host.
- `riftyGitHttp({ request? })`: isomorphic-git `http` plugin backed by `@riftydev/net` egress (not isomorphic-git's stock web client), so git smart-HTTP shares `node:http` routing. Streams the request body chunk-by-chunk into the net request, drains the response into an `AsyncIterableIterator<Uint8Array>`, propagates errors, honours an `AbortSignal`. Net `request` injectable for tests (the network boundary). Exports `GitHttp`/`GitHttpRequest`/`GitHttpResponse`.
- Real smart-HTTP clone integration test (`tests/network.integration.test.ts`): drives OUR `makeGit().clone()` against a real `git http-backend` CGI served over `node:http` (real refs negotiation, packfile, checkout) — no transport mock. Injects isomorphic-git's `http/node` real-TCP client via the `http` option (net's loopback registry isn't real TCP) so the facade still owns the call path. Deterministic bare repo (fixed identity+dates) → asserts the cloned `resolveRef('HEAD')` equals the canonical HEAD sha bit-for-bit. Capability-gated: loudly `console.warn`-skips when `git`/`git-http-backend` is genuinely unavailable (CI without the binary), never to dodge a real failure.
