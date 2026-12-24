### Fixed

- `git remote add` writes a url with `"`, `#`, `;`, `\` or outer blanks as git does; the next command no longer refuses the config.
- `git remote remove` of a remote that is not there (status 2) or under a header git does not remove (`[remote.o]`, status 1), `git remote add` of one that is there (status 3) and of `o/x` beside `o` (status 128) are refused with git's message.
- `git remote` lists remotes by name, and `git remote -v` one without a url.
- `git add` and `git status` obey `core.autocrlf` and `core.filemode` under a section header with a comment, and no longer stop at `core.filemode` `0`, `1` or empty.
