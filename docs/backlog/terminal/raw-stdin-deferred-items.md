---
area: terminal
status: draft
title: Raw stdin residuals — tty.setRawMode/isRaw, literal ETX, richer process groups
created: 2026-06-13
why: ADR-0230 shipped flowing child stdin/EOF, but stdin is no TTY (no setRawMode, as Node's piped stdin), isRaw is absent, Ctrl+C is always SIGINT, and richer process-group ownership is still deferred.
user_story: As a user typing into the rifty terminal running an interactive Node TUI (inquirer/blessed), I want `process.stdin.setRawMode(true)` plus literal `Ctrl+C`/`\x03` reaching the program; today stdin is no TTY and has no `setRawMode()` (as Node's piped stdin), `isRaw` is absent, and Ctrl+C is always SIGINT, so a program that needs raw mode (`setRawMode`/`isRaw`) or a literal Ctrl+C cannot work. Key-by-key bytes already reach a running command's stdin, so readline's own terminal-mode editing works (e2e `readline-prompt-terminal`).
sources: [ADR-0122, ADR-0225, ADR-0230, docs/public/compat/process.md]
code: [packages/runtime-js/src/builtins/process.ts]
---

## Context

ADR-0230 ships ordered flowing child stdin, explicit host EOF, UTF-8 decoding,
and real pause/resume; ADR-0225 ships live TTY resize. Runtime stdin is no TTY and,
as Node's piped stdin, has no `setRawMode()` (one a bootstrap marks TTY throws
`NotImplementedError`), has no `isRaw`, and the
terminal still turns Ctrl+C into SIGINT before raw input. One PTY actor owns the
active run, but raw/cooked state and richer process-group/job ownership do not
exist. Interactive Node TUIs therefore cannot enter raw mode or receive literal
ETX.

Workbench still sends `stdinIsTTY: false` even for terminal commands.
`childTerminalBootstrap` describes the output terminal. Track [input provenance](../runtime-js/stdin-terminal-source.md)
separately from raw mode. The installed
Duplex uses the pipe threshold and suppresses refill on a pause inside
a data handler, even when the source is a pipe. Preserve the
[one-answer cases](../runtime-js/reference/child-stream-stdin/pause/README.md#terminal-input)
without enabling raw mode or watch shortcuts on a pipe.

## Options or Next

Keep the three ADR-0122 residuals together: (1) `setRawMode`/`isRaw` with one
raw/cooked state owner, (2) literal ETX in raw mode while cooked mode keeps
SIGINT, and (3) process-group/foreground ownership beyond the current single
active-run route. Preserve loud throws until the whole reachable behavior is
defined and parity-tested.

## Reversibility

REVERSIBLE backlog wording. Implementing raw mode/ETX or richer ownership changes
observable behavior and requires the ADR path before merge.
