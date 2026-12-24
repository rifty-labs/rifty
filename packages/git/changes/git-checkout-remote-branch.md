### Added

- `guessRemoteBranch(name)`: the start point `git checkout <name>` takes from the one remote that has the branch. The result of a switch adds `left`: a detached HEAD that moved, with the commits nothing else names.

### Fixed

- A branch or tag named like a short commit id (`1234`, `cafe`) is found before the commit.
