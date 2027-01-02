---
area: kernel
status: draft
title: "After `exec`, a signal to the group reaches the parent in place of the program's status"
created: 2027-01-01
why: "a program that catches Ctrl-C and ends with its own status looks killed to the one that started it through `sh -c 'exec …'`"
user_story: "As a supervisor that runs `spawn('sh', ['-c', 'exec node server.js'])`, I want the status my server ends with after Ctrl-C, but today I see `null SIGINT`."
sources: [https://github.com/rifty-labs/rifty/pull/2247, docs/public/compat/process.md]
code: [packages/kernel/src/process-signals.ts, packages/shell/src/commands/_git-hooks.ts, tests/fixtures/real-tools/exec-under-group-signal.ts, tests/integration/exec-in-git-hook.parity.test.ts]
---

## Context

A program spawns another, which catches the signal and exits 4; the signal goes to the group. Node 24.16.0 with dash 0.5.12: one
process, `exit` is `4 null`. rifty, with no error:

| spawned | signal | rifty's `exit` | the program hears it |
|---|---|---|---|
| `sh -c 'exec node k.cjs'`, `env node k.cjs` | Ctrl-C, COI terminal | `null SIGINT` | yes |
| the same two | `timeout` (TERM), no-COI project command | `null SIGTERM` | yes |
| `sh -c 'exec node k.cjs'` | Ctrl-\, COI terminal; `timeout -s QUIT`, no-COI project command | `null SIGQUIT` | no |

Repro, Node read live, rifty's reading declared: «declared: after `exec` …» in `tests/browser-unit/terminal-signals.spec.ts`, «no-COI
timeout, declared: …» in `tests/no-coi/no-coi-stop.spec.ts`. By pid it is right (`child_process/sh-exec-signal`).
Not measured: the hosts with no root process table (`runBin`, a resident process, isolate-host).

`SignalDelivery.tree` takes the `sh` that `exec` replaced, and `env`, for a process of its own, with no listener, and ends it. #2247
left `env` as it is.

## Why it waits

PR #2247 (closed, not merged; branch `t3/fix-b43-signal-tree-replaced-by`) told the parent the program's status, and was stopped
after four review rounds. `git` and `xargs` run inside a living shell are no processes here: a signal to the group does not end them,
as it ends the real ones (in the terminal's line, a `sh -c` of that line too, it ends `xargs` and, since #2304, a `git` that waits for a
hook; not under a `sh` that is a process of its own, as below). On `main` the wrong answer, «the child died of the signal», is what stops them. Once the child
tells its true status, they go on. With a `#!/bin/sh` hook:

```
sh -c 'trap "echo t" INT; git commit -q -m next; echo st=$?'
.git/hooks/pre-commit: #!/bin/sh, exec node h.cjs (h exits 0 on SIGINT); SIGINT to the group while h runs
```

git 2.53.0: `st=130`, no commit. `main` 2d2a9d4be3: `st=1`, no commit. #2247 at 27f221bd3c: `st=0`, **the commit is made**.
`tests/integration/exec-in-git-hook.parity.test.ts` holds that nothing is committed or pushed there.

With a `#!/bin/bash` or `#!/usr/bin/env bash` hook `main` (e4198557a5) already commits (`pre-commit`, `commit-msg`) and pushes
(`pre-push`) on SIGINT to the group of `sh -c "trap 'echo trapped' INT; git …"`, in-process host; git does neither (2.53.0 with
bash 5.3.9; 2.43.0 with 5.2.21).

So this waits for the commands of a shell to die of a signal to the group. That is decided together with what Stop of a no-COI project
command delivers to the children of its program: today nothing (`packages/workbench/src/workers/no-coi-project-command.ts`).

## Traps for the next attempt

- `ChildCommandStdio.replaces: false` (`@riftydev/runtime-js`, exported) means «no replacement», as when it is left out. #2247 gave it
  another meaning, «by pid only», and a host's own executor that passes `false` then changed its answers. A new case takes a new field.
- `replacedBy` is set also where the `sh` lives on: an `exec` of a function in a pipeline's stage, of a nested `bash -c`, under a
  `timeout`. A signal by pid may follow it; a signal to the group may not.
- Signalling git itself does not show the lost commit: a shell that catches the key has to live on above it.

Neighbour: [killed-sh-gaps](../runtime-js/killed-sh-gaps.md), a signal by pid and `ps`.
