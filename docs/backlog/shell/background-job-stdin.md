---
area: shell
status: draft
title: "A background job's stdin is neither a terminal nor at its end"
created: 2026-12-23
why: "`node read-stdin.js &` stays `Running` for ever in the Workbench terminal: bash shows `Stopped` and `fg` resumes it; under `sh -c '… &'` the program reads an empty input and ends"
sources: [docs/public/compat/process.md, packages/shell/src/shell.ts, packages/workbench/src/glue/run-foreground-child.ts]
code: [packages/shell/src/shell.ts, packages/workbench/src/glue/run-foreground-child.ts]
---

## Context

A job has no `ctx.stdin`, so its process gets a pipe nobody writes or ends, with `isTTY` false. Node never
sees such a stdin. Observed (PR #1011 review, Node 24.16.0, bash on a pty, dash):

| line | bash prompt | `sh -c`, a script file (stdin = `/dev/null`) | rifty terminal |
|---|---|---|---|
| `node r.cjs &` (reads stdin to `end`) | `Stopped (tty input)` | `end`, exit 0 | `Running` for ever |
| `node p.cjs &` (spawns `node -p`, `stdio: 'inherit'`) | `starting`, `Stopped (tty output)`: the child's REPL | `undefined`, `closed 0` | `starting`, `Running` for ever |
| `node &` | `Stopped (tty output)`: the REPL | the empty program, exit 0 | the empty program, exit 0 |
| `esbuild a.js --watch … &` | `Running` | exits at once: stdin ended | `Running` (derived: no end of input) |

Two cases, two answers:

- **A line typed at the prompt.** No program ends by itself in bash either. Missing: `isTTY`, the `Stopped`
  state and `fg`. Needs job control (`terminal/raw-stdin-deferred-items`, `shell/background-job-model`).
- **`sh -c 'cmd &'` and scripts.** POSIX: a job's stdin is `/dev/null`; the end of input is right there. Owner:
  the shell language track. `child_process` `sh -c` and no-COI refuse `&` today; a typed `sh -c` reaches it.

Rejected: an ended stdin for every job. It stops `esbuild --watch &` typed at the prompt, which bash keeps
running and rifty does too.

## Options or Next

`sh -c` and scripts: the shell hands a job an ended stdin. The prompt: with job control. `node &`'s own
rule (`workbench-project-runtime.ts`, `noInput`) goes away with either.

## Reversibility

REVERSIBLE; each row needs its parity or browser row first.
