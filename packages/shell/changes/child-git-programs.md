### Added

- Programs start the shell's commands as programs: `spawn('git', ['status'])`, `execFile('cat', [file])`. Arguments arrive as given. Before, they threw `NotImplementedError('child_process.spawn.shell-command')`.
- `git commit` and `git push` name on stderr the repository's executable hooks (`.git/hooks`, `core.hooksPath`), which rifty does not run. Before, they were skipped without a word.

### Fixed

- `git` started by a program or by an `npm run` script works on the project's files. Before, it answered `git: no filesystem`.
