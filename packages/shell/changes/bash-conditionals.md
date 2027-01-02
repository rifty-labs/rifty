### Added

- Run Bash `[[ … ]]` conditions at the terminal, in `bash -c` and in bash files: `&&`, `||`, `!`, parentheses, file, string and arithmetic tests, `-v`, `-o`, and `==` / `!=` glob matches with extended patterns. `=~` is still refused by name (`shell.conditional-regex`).
- `OSTYPE` is `linux-gnu` unless the environment sets it.

### Changed

- `test -R` answers false (no nameref can exist here) and `test -N` on a missing file answers false, as bash. `-N` on an existing file is still refused.
- `[ -o name ]` answers for the options bash starts with (`hashall`, `braceexpand` …) and for those `SHELLOPTS` names, as bash.
- An expression that reads `GROUPS`, `OPTERR`, `BASH_VERSINFO`, `BASH_MONOSECONDS` or, in a function, `BASH_LINENO` is refused by name (`shell.special-parameter`, a literal `BASH_VERSINFO` `shell.array`) where it counted as 0. A name the line itself left unset (`unset OPTIND`, `local OPTIND`) is 0, as bash.
- `((36#PPID))` is a number, `set -u; ((a#b))` a syntax error, and a readonly name assigned in an expression ends a `set -e` shell, as bash.
- The hint of the `select` / `time` refusal (`shell.compound-command`) now names only `select and time`.
