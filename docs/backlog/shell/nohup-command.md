---
area: shell
status: draft
title: "`nohup` is no command: `nohup npm run dev > log 2>&1 &` ends with 127"
created: 2027-01-02
why: "an agent's usual way to start a server in the background fails with `nohup: command not found`; coreutils runs the command"
sources: [docs/public/compat/shell.md, docs/backlog/shell/reference/shell-probe-2027-01-02/repro.md]
code: [packages/shell/src/command-names.ts, packages/shell/src/commands/timeout.ts]
---

## Context

Found in the review of #2319 (B39 C3), outside its scope. No command, compat row or backlog item
names `nohup` (searched `packages/shell/src`, `docs/public/compat`, `docs/backlog`, traps, ADR
§Declined concepts). In an agent-command corpus survey (2026-12) 25 calls of about 3 500 (0.7%)
use `nohup`.

GNU coreutils 9.4 (the pinned `ubuntu:24.04`, bash 5.3.9 mounted) against rifty main bbd24cd9be:

| Line | coreutils 9.4 | rifty (terminal; `sh -c` the same with dash's words) |
|---|---|---|
| `nohup echo hi` (no TTY) | `hi`, 0 | `nohup: command not found`, 127 (`sh: 1: nohup: not found`) |
| `nohup sh -c 'echo bg' > log 2>&1 & wait $!` | 0, `log` holds `bg` | 127, `log` holds `nohup: command not found` |
| `nohup echo hi` at a TTY | `nohup: ignoring input and appending output to 'nohup.out'` on stderr, `hi` in `nohup.out`, 0 | 127 |
| `nohup nosuch` | `nohup: failed to run command 'nosuch': No such file or directory`, 127 | the same miss of `nohup` (operands unread) |
| `nohup` | `nohup: missing operand` + `Try 'nohup --help' …`, 125 | the same miss, 127 |
| `command -v nohup` | `/usr/bin/nohup`, 0 | 1, nothing (`which nohup` too) |

What `nohup` does (`nohup --help`, coreutils 9.4): runs the command with hangup ignored; stdin a
terminal → an unreadable file; stdout a terminal → appends to `nohup.out`, else `$HOME/nohup.out`;
stderr a terminal → stdout; status 125 its own failure, 126 found but not invoked, 127 not found,
else the command's. Nearest existing shape: `timeout` (starts a program as its child and passes
signals, `commands/timeout.ts`). Whether a closing tab sends SIGHUP in rifty is not measured; the
disposition belongs with `signals-that-end-a-command`. Size: not estimated.

## Reproduce

`reference/shell-probe-2027-01-02/repro.md`: cases `nohup …` of `cases.sh`, `cases.json`,
`cases-tty.json`.

## Challenge

challenge: 2027-01-02 — finding capture; no premise critic (README §Challenge)
