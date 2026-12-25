### Changed

- `checkout({ op: 'switch' })` takes `create: 'reset'` (`-B`), `detach` and `cwd`; the result adds `reset`, `upstream` and `kept`, and `oid` is `undefined` on an unborn branch. `CheckoutConflictError` carries `refusals` (reason and files) instead of `files`.

### Fixed

- A switch no longer loses staged changes. Before, a staged edit was overwritten and a newly added file deleted without a word. Where git itself drops staged files (their directory becomes a file), the switch is refused.
- An untracked file is never overwritten or deleted without `force`, ignored or not. git overwrites ignored ones; the refusal stays until every shell command leaves the index as git does.
- `force` never deletes a file where a submodule goes away, and is refused with `CallerDirectoryError` when the caller's directory is a file in the index or the target.
- A new branch with a start point gets the start point's files. Before, only the branch moved, and the next commit recorded the old files.
- A switch between commits where a file became a directory, or a directory a file, no longer stops halfway.
