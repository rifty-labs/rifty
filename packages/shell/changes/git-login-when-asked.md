### Fixed

- A login the server refuses is told as by git: `fatal: Authentication failed for 'https://host/repo.git/'`, status 128, of `git pull` 1.
- `git push --tags` in a repository without tags asks the receiver, as git, and ends with 0, not 128.
