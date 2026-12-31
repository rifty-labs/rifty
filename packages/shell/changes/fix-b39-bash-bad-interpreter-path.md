### Fixed

- A bash file, `bash file` and `bash -c` stop at the first executable `PATH` hit, though its `#!` interpreter does not start, and report bash's `bad interpreter` (126), instead of running another program of that name further on `PATH`. `bash -c` stops so also at `#!/work/interp` (a script of the project), `#!/bin/cat` and `#!/usr/bin/basename`, which Linux runs. `command -v` and `which` run from bash name that hit, `which` by `env`, `xargs`, `timeout` or `find -exec` too; `which` of `echo`, `printf`, `pwd`, `true`, `false`, `cd` and `kill` prints the name, as before.
