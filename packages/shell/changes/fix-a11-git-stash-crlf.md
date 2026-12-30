### Fixed

- `git apply` takes a patch over a file with CRLF where `core.autocrlf` or `.gitattributes` convert it, and writes the file with the line ends git gives it.
- `git add`, `status`, `rm`, `revert`, `stash` see an edit in line ends alone as git does: ` M`, and nothing overwrites or removes the file.
