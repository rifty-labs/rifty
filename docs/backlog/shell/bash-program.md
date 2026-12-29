---
area: shell
status: draft
title: "Bash conditions, arrays and stdin programs"
created: 2026-12-26
why: "Project builds using [[ … ]] or arrays stop before the first command."
sources: [docs/public/compat/shell.md, docs/public/compat/process.md, bash 5.3.9]
code: [packages/shell/src/exec-commands.ts, packages/shell/src/sh-file.ts]
---

## Remaining

- `[[ … ]]`, `OSTYPE`, indexed arrays, `declare`. Then `pushd/popd` and process substitution by program.
- `bash -s` and stdin with no file. A `read` in the program consumes input from the same descriptor.
  `BASH_ENV`, other invocation options and `BASH_VERSINFO` remain named refusals.
- Not bash's yet: `SHLVL` of the last program (one more), `$?` after a profile's `return n`, `$SHELL`, `$TERM`, `$HISTCMD`
  in an empty environment, `BASH_ARGV0=…` renaming `$0`, `trap … EXIT` when bash itself gets SIGTERM, a syntax
  error in a profile (bash goes on), `bash --version`, `printf` widths and `%q`, `HOSTNAME` assigned inside `if`, `{ }` or a function.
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
