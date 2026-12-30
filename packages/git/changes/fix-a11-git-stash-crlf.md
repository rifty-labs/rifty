### Fixed

- `stash push`/`pop` and `add` convert line ends as git does, per path: `core.autocrlf`, `core.eol` and the `.gitattributes` attributes `text`, `-text`, `text=auto`, `eol`, `binary`, `crlf`. A CRLF file no longer comes back LF from a stash with `core.autocrlf=true`, and `-text` keeps its CR in `add` and `stash`. Other verbs still write files without conversion.
