---
area: shell
status: draft
title: "Programs and scripts cannot start bash"
created: 2026-12-26
why: "A project that names bash fails before the interpreter reads even a simple command."
sources: [docs/public/compat/shell.md, docs/public/compat/process.md, bash 5.3.9]
code: [packages/shell/src/exec-commands.ts, packages/shell/src/sh-file.ts]
---

## Context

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
