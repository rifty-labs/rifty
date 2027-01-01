### Fixed

- The Source Control panel and the first commit of a starter read the files `[include]` and `[includeIf]` of `.git/config` name, `~/` from the terminal's HOME. A guest path in full (`/home/rifty/…`, `gitdir:/home/project/…`) only the terminal finds. An include that stops git (a cycle, a directory) now keeps the project from opening, as a bad line of `.git/config` does.
