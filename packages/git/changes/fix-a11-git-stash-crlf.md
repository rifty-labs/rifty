### Fixed

- Line ends are converted as git does, per path: `core.autocrlf`, `core.eol` and the `.gitattributes` attributes `text`, `-text`, `text=auto`, `eol`, `binary`, `crlf` decide in `add`, `commit`, `status`, `diff`, `ls-files -m`, `rm` and `stash`. A CRLF file no longer comes back LF from a stash with `core.autocrlf=true`, and `-text` keeps its CR. `checkout`, `switch`, `merge`, `restore` and `clone` still write files without conversion.
