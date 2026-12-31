### Fixed

- With `core.autocrlf` `true` or `input` line ends are converted as git does, per path: the `.gitattributes` attributes `text`, `-text`, `text=auto`, `eol`, `binary`, `crlf` decide in `add`, `commit`, `status`, `diff`, `ls-files -m`, `rm` and `stash`. A CRLF file no longer comes back LF from a stash, and `-text` keeps its CR. `checkout`, `switch`, `merge`, `restore` and `clone` still write files without conversion. Without `core.autocrlf` nothing changes: the attributes do nothing.
