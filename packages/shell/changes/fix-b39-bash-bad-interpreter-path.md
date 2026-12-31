### Fixed

- A bash file, `bash -c` and `bash file` stop at the first executable `PATH` hit, though its `#!` interpreter does not start, and report bash's `bad interpreter` (126), instead of running another program of that name further on `PATH`; `command -v` and `which` name that hit in bash.
