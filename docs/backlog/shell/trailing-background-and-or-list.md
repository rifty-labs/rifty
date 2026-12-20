---
area: shell
status: draft
title: "A trailing `&` backgrounds the whole AND-OR list, and a job in a typed `sh -c` writes its output"
created: 2026-12-20
why: "`false && echo x &` exits 1 in the rifty terminal (dash/bash: 0, the list runs in the background); the foreground status and which commands block differ from a real shell"
sources: [docs/public/compat/shell.md, packages/shell/src/shell.ts]
code: [packages/shell/src/shell.ts]
---

## Context

Observed (PR t3/sh-line-exit review, dash 0.5.12, rifty COI terminal `Shell`, background allowed):
`Shell.run`'s `trailingBackground` runs the part before the last `&&`/`||` in the foreground and
only the last command as the job. POSIX: `&` applies to the whole AND-OR list.

| line | dash | rifty |
|---|---|---|
| `false && echo x &` | 0, nothing printed | 1 |
| `sh -c 'exit 3 && echo nope &'` (typed) | 0 | 3 (the `exit` ran in the foreground) |
| `sh -c 'exit 9 \|\| : &'` (typed) | 0 | 9 |

Also: a job inside a typed `sh -c '… &'` writes nowhere: `runShLine` hands the nested Shell
`onOutput`, `runBackgroundJob` forwards only `onChunk`, so `sh -c 'echo hi &'` prints nothing
(dash: `hi`) and `sh -c 'exit bad &'` loses dash's `Illegal number` line. Main's too for `echo`.

Main's too for the first row (the `exit` rows were `shell.builtin` refusals there). `child_process`
`sh -c` and no-COI refuse `&` (`shell.background`), so only the terminal reaches it. Owner: shell.
Trigger: a typed `a && b &`. Compat: row «Trailing `cmd &`» ⚠️. Dedup: `shell/background-job-model`
(job table, stale: `&` runs since), `shell/trailing-list-operator-eof` (a list ending in an
operator): neither owns the AND-OR grouping.
