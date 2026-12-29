---
area: shell
status: draft
title: "Bash associative arrays and stdin programs"
created: 2026-12-26
why: "Builds that deduplicate paths with declare -A stop before the first command."
sources: [docs/public/compat/shell.md, docs/public/compat/process.md, bash 5.3.9]
code: [packages/shell/src/exec-commands.ts, packages/shell/src/sh-file.ts]
---

## Remaining

- `declare -A`, `mapfile`, `pushd/popd` and process substitution.
- Conditional regex back-references and diagnostics, array declaration tracing.
- Not bash's in arrays and `[[ … ]]`: under `set -u`, `${#a[@]}` of an array never given a value is 0, not an error;
  `[[ -N f ]]` on a file that is there (refused: a read leaves no time);
  `${a[-9]}` before the first element ends the program, `unset 'a[-9]'` is silent; `a[ ${#a[@]} ]=x`, blanks around a
  subscript in a subscript, is a command name; `a[$((i))]=~/x` keeps `~`; `a=([1]={x,y})` expands the braces; a prefix `a[0]=x cmd` gives
  no diagnostic; quoted `]` or `.` inside a regex's `[…]` is read with a backslash; `*a`, `a{`, `a|*b` pass as regexes; a
  few captures of nested repeats with empty branches, a few `!()` and `*()` nested in each other.
- `bash -s` and stdin with no file. A `read` in the program consumes input from the same descriptor.
  `BASH_ENV`, other invocation options and `BASH_VERSINFO` remain named refusals.
- Not bash's yet: `SHLVL` of the last program (one more), `$?` after a profile's `return n`, `$SHELL`, `$TERM`, `$HISTCMD`
  in an empty environment, `BASH_ARGV0=…` renaming `$0`, `trap … EXIT` when bash itself gets SIGTERM, a syntax
  error in a profile (bash goes on), `bash --version`, `printf` widths and `%q`, `HOSTNAME` assigned inside `if`, `{ }` or a function.
- A bash file: an error in `$((…))` (`m=08; $((m + 1))`, `1/0`) or `${a!b}` ends it with 1; bash drops the top-level
  command and runs the next with `$?` 1, under `set -e` too. A here-document cut by the end of the file and a syntax
  error in a file found on `PATH` name another file and line than bash.
- `BASH_ENV=''` is refused; bash ignores it. `exec ./x.sh` passes `$0` as typed; bash the full path.
- `ls -t` orders a link to a file by its target's time, GNU by the link's own.
- No-COI with the npm image: projects of one sandbox keep the bash launchers of the first project's root (`/app`, then `/`:
  `/bin` still holds `bash` and cannot be renamed).

## Original evidence

Workbench terminal (Chromium COI, `d6eca04747`) against Linux (Node 24.16.0, bash 5.3.9):

`require('child_process').spawn('bash', ['-c', 'echo x'])` emits `error` with
`spawn bash ENOENT`. On Linux the child writes `x` to its stdout pipe and exits 0.

Save these lines as `run.sh` (executable on Linux):

```sh
#!/bin/bash
set -e
for i in 1 2; do echo hi $i; done
```

`./run.sh` reports `/bin/bash: bad interpreter: No such file or directory` (127),
`bash run.sh` reports `bash: command not found` (127). `sh run.sh` prints `hi 1` and
`hi 2` (0), as do all three invocations on Linux.
