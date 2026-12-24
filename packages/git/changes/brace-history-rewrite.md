### Changed

- The walk that finds commits a switch leaves behind, and how far a branch is ahead and behind, is rewritten from observed behaviour and checked against recorded answers of live git.

### Fixed

- `git branch -vv` and `git branch -d` count exactly whatever the dates of the commits are, and refuse, as git does, when a commit they need is lost.
- `git checkout` away from a detached HEAD no longer lists commits a branch still has unless a commit is dated over a week later than one made after it; git may after any clock set back.
- `git branch -d`, the counts of `-v` and `-vv` and leaving a detached HEAD go by a history rifty reads as git does, or are refused (exit 128, nothing changes): where a commit they read has a `git replace` ref, with `info/grafts`, `commondir`, a `packed-refs` or `.git/shallow` not in git's own form, or an upstream in `.git/config.worktree`. Before, `-d` could delete an unmerged branch there.
- `git branch -vv` and `-d` compare a branch whose upstream is an annotated tag with the commit under the tag.
