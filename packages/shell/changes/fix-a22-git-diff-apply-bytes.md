### Fixed

- `git diff`, `git show` and `git apply` keep the bytes of a file: a BOM, Latin-1 and other bytes that are not UTF-8 are printed and written as git does, no longer dropped or turned into U+FFFD, and a deletion no longer removes a file whose bytes differ from the ones the patch removes. `git apply` changes a file that has a NUL, no longer refused (`git.apply.binary`).
