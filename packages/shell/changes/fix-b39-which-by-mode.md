### Fixed

- `which` and `command -v` name a command by its file's mode, in every shell: the first file on `PATH` with its execute bit (debianutils `which`, dash); bash's `command -v` that or else the first file. A file whose `#!` interpreter does not start is named, not passed over for the next one; a launcher in the terminal's upward `node_modules/.bin` without its execute bit is not found by `which`. A project saved before 2026-12-09 and not installed again reads without execute bits: `which` finds none of its launchers until `npm install` or `chmod +x`.
