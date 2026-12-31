### Fixed

- With `core.autocrlf` `true` or `input` `git apply` takes a patch over a file with CRLF, and writes the file with the line ends git gives it.
- With `core.autocrlf` `git status` shows an edit from LF to CRLF alone as git does (` M`), and `rm`, `revert` and `stash pop` do not overwrite or remove the file.
