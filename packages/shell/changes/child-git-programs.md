### Added

- Programs start the shell's commands as programs: `spawn('git', ['status'])`, `execFile('cat', [file])`. Arguments arrive as given. Before, they threw `NotImplementedError('child_process.spawn.shell-command')`.
- A `git commit` or `git push` that went through names on stderr the repository's executable hooks (`.git/hooks`, `core.hooksPath`), which rifty does not run. Before, they were skipped without a word.

### Changed

- Of two git commands that write one repository at once the second waits for the first; when the first still writes after 5 s, the second is refused with status 128. git refuses the second at once.
- After `cd` through a link, git works on the repository that holds the link's target, as git does.

### Fixed

- `git stash` no longer puts an author into `.git/config` while it works.
- `git` started by a program or by an `npm run` script works on the project's files. Before, it answered `git: no filesystem`.
- `cat` passes stdin on as it comes and reads it once for several `-`; before, it answered only at the end of stdin.
