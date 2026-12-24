### Added

- `git checkout <name>` and `git switch <name>` make the branch from the remote that has it and follow it. Before, they failed, so a clone's other branches took `checkout -b <name> origin/<name>`.
- Leaving a detached HEAD names the commits no branch holds, as git does.

### Fixed

- `git branch <name>`, `-d`, `-m` are refused as not implemented. Before, they printed the list of branches with exit 0 and did nothing.
