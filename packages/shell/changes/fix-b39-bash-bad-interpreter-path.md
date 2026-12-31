### Fixed

- A bash file, `bash file` and `bash -c` stop at the first executable `PATH` hit, though its `#!` interpreter does not start, and report bash's `bad interpreter` (126), instead of running another program of that name further on `PATH`. They stop so also at a script of the project, `/bin/cat` or `/usr/bin/basename` as interpreter, which Linux runs. `command -v` and `which` run from bash name that hit, `which` by `env`, `xargs`, `timeout` or `find -exec` too; `which` of `echo`, `printf`, `pwd`, `true`, `false`, `cd` and `kill` prints the name, as before.
