### Added

- Programs start the shell's commands as programs: `spawn('git', ['status'])`, `execFile('cat', [file])`. Arguments arrive as given. Before, they threw `NotImplementedError('child_process.spawn.shell-command')`.
- A `git commit` or `git push` that went through names on stderr the repository's executable hooks (`.git/hooks`, `core.hooksPath`), which rifty does not run. Before, they were skipped without a word.

### Changed

- Of two git processes that write one repository at once the second waits for the first, up to 5 s, then is refused with status 128. Before, one could lose the other's change. git refuses the second at once.
- A killed git command (`kill()`, `timeout`, Ctrl-C) writes nothing more. Before, it finished its work.
- After `cd` through a link, git works on the repository that holds the link's target, as git does.

### Fixed

- `git` started by a program or by an `npm run` script works on the project's files. Before, it answered `git: no filesystem`.
- `cat` passes stdin on as it comes and reads it once for several `-`; before, it answered only at the end of stdin.
