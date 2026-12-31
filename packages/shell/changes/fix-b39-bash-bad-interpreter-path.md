### Fixed

- A bash file, `bash -c` and `bash file` stop at the first `PATH` hit whose `#!` interpreter does not start and report bash's `bad interpreter` (126), instead of running another program of that name further on `PATH`. `/bin/sh`, `env` and `xargs` still go past it, as dash's `execvp`; an `npm run` line now does too.
- `command -v` and `which` name that first hit, in sh too. A file without its execute bit is no hit.
- An interpreter that is a directory or a file without its execute bit is `Permission denied`; a project file as interpreter is refused by name (`shell.exec.interpreter-file`).
- `which` does not offer a bash launcher without its execute bit from the upward `node_modules/.bin`; that search and `npx` go on to a parent's.
