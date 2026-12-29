### Added

- Run `bash file args` and executable bash scripts from npm, Git hooks, the terminal and Node child processes. Each file is checked in full when opened.

### Fixed

- `echo -e` reads bash's escapes (`\033[31m`, `\x1b`, `\e`, `\u2713`, `\c`); `printf` reads `\e`, `\a`, `\b`, `\f` and `\v` too.
- A git hook needs its owner's execute bit: `chmod u-x` turns it off.
- `ls` sorts directory operands after the file group, respecting `-r` and `-t`, as GNU ls does for `ls -A .my .husky/_`.
