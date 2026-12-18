---
area: terminal
status: draft
title: Keys typed into an auto-started project's tab reach its program
created: 2026-12-18
why: The run the Workbench starts for a project (CLI entry, dev server) shows in a terminal tab, but no key reaches it; under Node a program started at a terminal reads that terminal (TTY stdin, raw mode, ^C as a key)
sources: [docs/adr/terminal/0619-owner-line-discipline-makes-terminal-stdin-a-node-tty.md, docs/public/compat/process.md]
code: [apps/playground/src/adapters/playground-terminal-ui.ts, packages/terminal/src/terminal.ts, packages/workbench/src/workbench/node-project-runtime.ts, packages/workbench/src/workbench/vite-project-runtime.ts]
---

## Context

#915 review (R2, Codex): `startProject()` marks its tab running without the
terminal widget entering busy input, so keys go to the line editor and
Ctrl+C to the page-side stop. Until keys can reach the run, its fd 0 is
declared non-TTY (`pty:exec stdinIsTTY: false`, browser-unit
`project-run-stdin`), as before #915.

## Next

Route the project tab's keys to its run's discipline (busy input for the
project run), then drop `stdinIsTTY: false` from the project runtimes and flip
`project-run-stdin` with its PTY reading (a CLI waiting on a raw key gets it;
`^C` reaches it as SIGINT in cooked mode).
