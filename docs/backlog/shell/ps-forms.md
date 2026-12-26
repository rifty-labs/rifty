---
area: shell
status: draft
title: "`ps aux`, `ps -ef`, `ps -p <pid> -o …` print the process table"
created: 2026-12-24
why: "about 30 of the 42 recorded agent commands with `ps` are `ps aux`, mostly `| grep x`; rifty refuses every form but `ps` and the lists of pids"
user_story: As an agent in a rifty project, I want `ps aux | grep vite` to show the dev server's row, but today it throws `NotImplementedError('child_process.ps')`.
sources: [docs/public/compat/process.md, docs/public/compat/shell.md]
code: [packages/kernel/src/_process-listing.ts, packages/runtime-js/src/builtins/child_process.ts]
---

## Context

Counted over 10 098 recorded agent commands, 2026-12-24. The table has the pid, parent and command line. `aux` also prints `USER
%CPU %MEM VSZ RSS TTY STAT START TIME`: per process, the browser gives none of the CPU and memory
readings. To settle: what those columns print without a made-up number (`-o pid,ppid,comm,args`
needs none of them). `ps-tree` asks `ps -A -o ppid,pid,stat,comm`.
