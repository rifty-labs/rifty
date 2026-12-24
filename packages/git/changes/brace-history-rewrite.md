### Changed

- The walk that finds commits a switch leaves behind, and how far a branch is ahead and behind, is rewritten from observed behaviour and checked against recorded answers of live git.

### Fixed

- `git branch -vv` and `git branch -d` count exactly whatever the dates of the commits are, and refuse, as git does, when a commit they need is lost.
- `git checkout` away from a detached HEAD no longer lists commits a branch still has when a clock was wrong by less than a week; git itself may.
- `git branch -d` and `-vv` go by `git replace` and by a `.git/shallow` in capitals; a damaged `.git/shallow` is an error.
- `git branch -vv` and `-d` compare a branch whose upstream is an annotated tag with the commit under the tag.
