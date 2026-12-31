### Fixed

- `git apply` of a patch cut short inside a hunk (its last added line without LF) writes nothing and exits 128, as git does; it used to apply the files before the cut, deletions included, and write the cut line.
- `git apply` takes a blank CRLF line between files or at the end of a patch, as git does. A blank line ends a patch: a hunk after it stops the whole patch (128), as in git.
