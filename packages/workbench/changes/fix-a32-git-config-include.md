### Fixed

- The Source Control panel and the first commit of a starter read the files `[include]` and `[includeIf]` of `.git/config` name, `~/` from the terminal's HOME. A guest path in full (`/home/rifty/…`, `gitdir:/home/project/…`) only the terminal finds.
