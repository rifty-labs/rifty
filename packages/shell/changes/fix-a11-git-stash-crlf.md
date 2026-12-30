### Fixed

- `git apply` takes a patch over a file with CRLF where `core.autocrlf` or `.gitattributes` convert it, and writes the file with the line ends git gives it.
- `git add`, `status`, `rm`, `revert`, `stash` see an edit from LF to CRLF alone as git does: ` M`, and they do not overwrite or remove the file. An edit from CRLF to LF alone, which gives the bytes of the blob, still counts as unchanged.
