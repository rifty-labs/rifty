### Fixed

- `git pull https://user:password@host/…` no longer writes the password into the merge commit's message. Commits made before keep it: change such a password.
- `git clone`, `fetch`, `pull`, `push`, `ls-remote` and `remote` no longer show the name and the password of an address in an error, nor the value of an option they do not know.
- `git clone <url>` names the directory as git does: `https://user:password@host` clones into `host` (before, the password was in the name), `https://host/x/.git` into `x`. Where git finds no name, it is refused.
