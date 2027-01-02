---
area: shell
status: draft
title: "Bash programs: stdin, `BASH_ENV`, other options and readings still not bash's"
created: 2026-12-26
why: "A bash program read from stdin, with `BASH_ENV` or an option rifty lacks is refused by name; some readings of the ones it runs differ from bash 5.3.9"
sources: [docs/public/compat/shell.md, docs/public/compat/process.md, bash 5.3.9]
code: [packages/shell/src/exec-commands.ts, packages/shell/src/sh-file.ts]
---

## Remaining

- Arrays, `[[ … =~ … ]]` and `BASH_REMATCH`, `read -a`, `declare`: `bash-indexed-arrays.md`. Then `pushd/popd` and
  process substitution by program.
- `bash -s` and stdin with no file. A `read` in the program consumes input from the same descriptor.
  `BASH_ENV`, other invocation options and `BASH_VERSINFO` remain named refusals, so do `SHELLOPTS` and `BASHOPTS` names
  that change what a program does (`noclobber`, `posix`, `nullglob` …: `bash-program.ts`).
- Not bash's yet: `!x` in a file under inherited `history` and `histexpand` (bash expands it), `SHLVL` of the last
  program (one more), `$?` after a profile's `return n`, `$SHELL`, `$TERM`, `$HISTCMD`
  in an empty environment, `BASH_ARGV0=…` renaming `$0`, `trap … EXIT` when bash itself gets SIGTERM, a syntax
  error in a profile (bash goes on), `bash --version`, `printf` widths and `%q`, `HOSTNAME` assigned inside `if`, `{ }` or a function.
- A bash file: an error in `$((…))` (`m=08; $((m + 1))`, `1/0`) or `${a!b}` ends it with 1; bash drops the top-level
  command and runs the next with `$?` 1, under `set -e` too. A here-document cut by the end of the file and a syntax
  error in a file found on `PATH` name another file and line than bash.
- `BASH_ENV` set by a login profile, exported or not: bash runs that file before its own file or line, rifty ignores it
  without a word (`bash-program.test.ts`, "a gap of a login bash"). `BASH_ENV=''` is refused; bash ignores it. `exec ./x.sh` passes `$0` as typed; bash the full path.
- With and without `-l` (`bash-program.test.ts`, "a gap with and without -l"): `CDPATH=$HOME/b; cd bin` goes to `$HOME/b/bin` in
  bash, to `./bin` in rifty; `foo` found by `PATH=$HOME/bin/:…` has `BASH_SOURCE` `$HOME/bin/foo` in bash, `$HOME/bin//foo` in rifty.
- `ls -t` orders a link to a file by its target's time, GNU by the link's own.
- No-COI with the npm image: projects of one sandbox keep the bash launchers of the first project's root (`/app`, then `/`:
  `/bin` still holds `bash` and cannot be renamed).
