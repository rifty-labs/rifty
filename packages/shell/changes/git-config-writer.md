### Fixed

- `git remote add` writes a url with `"`, `#`, `;`, `\` or outer blanks as git does; the next command no longer refuses the config.
- `git remote remove` of a remote that is not there (status 2) or under a header git does not remove (`[Remote "o"]`, status 1) and `git remote add` of one that is there (status 3) are refused with git's message.
- `git remote` lists remotes by name, and `git remote -v` one without a url.
- `git add` and `git status` obey `core.filemode` under a section header with a comment, and no longer stop when it is a number or empty.
- `git clone` of a repository whose HEAD is a commit, not a branch, stands on that commit; it failed.
- `git config`, `git remote` and `git branch -m`, `-d` keep every byte of the other lines of `.git/config`, also in a file that is not UTF-8 or starts with a BOM.
- `git config <key> <value>` of a key with several values is refused (status 5); it replaced the last.
