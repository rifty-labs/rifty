### Fixed

- The Source Control panel and the first commit of a starter read the files `[include]` and `[includeIf]` of `.git/config` name, `~/` from the terminal's HOME. A guest path in full (`/home/rifty/…`, `/tmp/…`, `gitdir:/home/project/…`) only the terminal finds. Where an include stops git (a cycle, a directory, `~user/`), a project that has a commit opens with `Source control refresh failed`; `Retry scm` names the refusal, until the setting is mended in the terminal.
