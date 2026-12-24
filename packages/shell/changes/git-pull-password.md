### Fixed

- `git pull https://user:password@host/…` no longer writes the password into the merge commit's message, and no git command shows it in an error. Commits made before keep it: change such a password.
- `git clone https://user:password@host` clones into `host`. Before, the directory was named by the password too.
