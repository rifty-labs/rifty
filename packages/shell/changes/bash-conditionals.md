### Added

- Run Bash `[[ … ]]` conditions at the terminal, in `bash -c` and in bash files: `&&`, `||`, `!`, parentheses, file, string and arithmetic tests, `-v`, `-o`, and `==` / `!=` glob matches with extended patterns. `=~` is still refused by name (`shell.conditional-regex`).
- `OSTYPE` is `linux-gnu` unless the environment sets it.

### Changed

- `test -R` answers false (no nameref can exist here) and `test -N` on a missing file answers false, as bash. `-N` on an existing file is still refused.
- The hint of the `select` / `time` refusal (`shell.compound-command`) now names only `select and time`.
