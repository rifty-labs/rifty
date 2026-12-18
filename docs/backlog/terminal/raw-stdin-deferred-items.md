---
area: terminal
status: draft
title: Terminal residuals after ADR-0619 — job control, SIGQUIT, flow control, termios
created: 2026-06-13
why: ADR-0619 made terminal stdin a Node TTY (raw mode, cooked discipline, literal ETX); `^Z`, `^\`, `^S` and `stty` remain loud refusals
user_story: As a user at the rifty terminal, I want `^Z`/`fg`, `^\` and `^S`/`^Q` to act as on a Linux PTY; today the discipline prints `rifty: terminal … is not supported` and keeps the input.
sources: [ADR-0122, ADR-0230, ADR-0619, docs/public/compat/process.md]
code: [packages/shell/src/terminal-line-discipline.ts, packages/workbench/src/workers/pty-server.ts]
---

## Context

ADR-0619 landed `setRawMode`/`isRaw`, `tty.ReadStream`/`WriteStream`
identity, cooked echo/erase/EOF and literal `\x03` in raw mode. Left, each a
loud refusal with input kept (live Node: `^Z` stops the job, `^\` SIGQUIT
core-dumps, `^S` stops output until `^Q`): job control and process groups
beyond the single active run, SIGQUIT, output flow control, and termios
changes (`stty`, `tcsetattr`-style modes beyond raw/cooked). Catchable SIGINT:
`terminal/catchable-sigint-in-terminal`.

## Options or Next

Job control needs background jobs with stopped state (`shell/background-job-*`)
first; SIGQUIT and flow control follow the same signal delivery as
`terminal/catchable-sigint-in-terminal`.

## Reversibility

REVERSIBLE backlog wording; each behavior needs its parity row first.
