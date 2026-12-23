### Added

- Programs start the shell's commands as programs: `spawn('git', ['status'])`, `execFile('cat', [file])`. Arguments arrive as given. Before, they threw `NotImplementedError('child_process.spawn.shell-command')`.
- A `git commit` or `git push` that went through names on stderr the repository's executable hooks (`.git/hooks`, `core.hooksPath`), which rifty does not run. Before, they were skipped without a word.

### Changed

- Two git processes that write one repository's index or config at once: the second is refused, as git does (`.git/index.lock`, `.git/config.lock`).

### Fixed

- `git` started by a program or by an `npm run` script works on the project's files. Before, it answered `git: no filesystem`.
- `cat` passes stdin on as it comes and reads it once for several `-`; before, it answered only at the end of stdin.
