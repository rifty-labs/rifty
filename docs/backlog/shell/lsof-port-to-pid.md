---
area: shell
status: draft
title: "`lsof -i :3000` names the process that listens on a port"
created: 2026-12-24
why: "`lsof -ti:3000 | xargs kill` is how people and agents free a port; rifty says `lsof: command not found`"
user_story: As an agent in a rifty project, I want `kill $(lsof -ti:3000)` to free the port, but today `lsof` does not exist.
sources: [docs/public/compat/shell.md, docs/backlog/shell/missing-posix-builtins.md]
code: [packages/shell/src/processes.ts, packages/shell/src/commands/_pgrep.ts, packages/workbench/src/glue/shell-processes.ts]
---

## Context

One of 10 098 recorded agent commands starts `lsof`, six `fuser`, six `ss` (counted 2026-12-24). The shell sees the process table
(`ShellProcesses`), not the ports. Needed from the machine's table of listening ports: for a port, the
pid that listens, its address and protocol; for a pid, its ports. That table is being built with
Node's own `http.Server` over it; `lsof` waits for it.

Forms to measure against real `lsof` 4.99: `-i :PORT`, `-i tcp:PORT`, `-ti:PORT`, `-ti tcp:PORT -sTCP:LISTEN`,
`-nP -iTCP -sTCP:LISTEN`; status 1 with no output when nothing listens.
