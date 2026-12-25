---
area: shell
status: draft
title: "`timeout` under `timeout`: a signal it does not catch, and `-s INT` twice"
created: 2026-12-25
why: "`timeout -s USR1 5 timeout 60 node x` is refused, and a program hears a second SIGINT that GNU keeps from it"
sources: [https://github.com/rifty-labs/rifty/pull/1515]
code: [packages/shell/src/commands/_timeout.ts, packages/shell/tests/timeout.test.ts]
---

## Context

GNU coreutils 9.7 with Node 24.16.0, 2026-12-25; the program has listeners and prints what it hears.

- `timeout` passes on TERM, HUP, INT, QUIT and the signal of its own `-s`; ALRM is the end of its
  time. Of USR1, USR2, PIPE, IO, PROF, XCPU, XFSZ, VTALRM, STKFLT, PWR and ABRT it dies (128 + n) and
  the program lives on, unheard, with no parent. Here a program does not outlive the command it
  runs under, so the inner `timeout` kills it and throws `shell.timeout.nested-signal`. A script of
  npm between the two is the same case. `kill -USR1 $!` on a job does not come here: it goes to the
  job's programs.
- A signal passed on once is not passed again: `timeout 5 timeout 4 node x`, one SIGTERM. INT and
  QUIT are passed each time, because `ctx.foreground` does not say who sent them: a terminal gives a
  key to the whole group, and the program must hear the second Ctrl-C. So under
  `timeout -s INT 5 timeout -s INT 4 node x` the program hears SIGINT twice, GNU's once: a server
  that leaves at once on the second one does.

Both need `ctx.foreground` to tell a key from a signal sent to one process; the first needs an
orphan too, as `sh -c 'node x; …'` under `timeout` does (compat/shell.md, row `timeout`).
