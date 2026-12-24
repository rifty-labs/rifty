### Fixed

- `git remote add` writes a url with `"`, `#`, `;`, `\` or outer blanks as git does; the next command no longer refuses the config.
- `git remote remove` of a remote that is not there (status 2) and `git remote add` of one that is (status 3) are refused with git's message.
- `git remote` lists remotes by name, and `git remote -v` one without a url.
- `git add` and `git status` obey `core.autocrlf` and `core.filemode` under a section header with a comment.
- A value in `.git/config` with an escape git does not know (`\d`) stops the command, as in git.
