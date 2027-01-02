---
area: shell
status: draft
title: "`timeout` without `--foreground` in a line without job control keeps a key from its program, as GNU's does"
created: 2027-01-01
why: "inside `sh -c`, an npm script or `spawn`, rifty passes Ctrl-C to the program under `timeout`; live GNU coreutils and uutils do not"
sources: [docs/backlog/shell/reference/a33-signal-readings.md, docs/public/compat/shell.md, "https://www.gnu.org/software/coreutils/manual/html_node/timeout-invocation.html"]
code: [packages/shell/src/commands/_timeout.ts]
---

## Context

`sh -c "trap 'echo t' INT; timeout 20 node h0.cjs; echo st=$?"`, SIGINT to the line's group while `h0`
(exits 0 of INT, 9 on its own later) runs:

| | live | rifty main `2d2a9d4be3` |
|---|---|---|
| GNU coreutils 9.7 | `t`, `st=9`: `h0` never hears the key | `h0` hears it: `st=0` (`h0 … hdef`: `st=130`) |
| uutils coreutils 0.10 | `t`, `st=9` | same as above |
| `--foreground`, GNU 9.7 | `h0` hears it, `st=0` | as GNU (uutils 0.10: `st=130`) |

Without `--foreground` GNU's `timeout` makes itself a group leader (the manual: `--foreground` is for "when not
invoking timeout from an interactive shell prompt"). At an interactive prompt the job is already a group of its
own and the terminal's, so Ctrl-C reaches the program there too (not measured). Inside a line without job control
(`sh -c`, an npm script, `spawn`) the key to the line's group misses `timeout` and its program. rifty's `timeout`
joins the line's foreground everywhere and passes every key on (compat `shell.md`: "The program and each of its
descendants get the signal"). Measured in the in-process host and the terminal model, a `sh -c` line in both;
the Workbench terminal not run.

## Question

Follow GNU inside such lines (`sh -c '…; timeout 60 node x'`, an npm script with `timeout`): Ctrl-C would no
longer reach that program, as it does not live; a typed `timeout 60 npm run dev` keeps stopping. The user's
choice: it changes what a script under Ctrl-C does today.
