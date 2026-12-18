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

Smaller TTY deltas found in the #915 review (none in its parity rows yet):

- `^D` on an empty line ends the child's stdin for good (`runForegroundChild`
  pump `end()`); Linux gives one zero-length read and keeps reading
  (`fs.readSync(0)` twice on `^Dz⏎`: Node `0`, `7a0a`).
- `tty.isatty(0)` stays true after `fs.closeSync(0)`; `fs.fstatSync(0)` is a
  FIFO, not a character device, on terminal stdin.
- A non-TTY stdin keeps an own `isTTY: false` (Node: absent). Pre-existing.
- `node x > f` / `node x | cat` drop stderr's TTY identity too (Node keeps
  stderr a `tty.WriteStream`). Pre-existing.
- A shell builtin blocked in `stdin.read()` (`cat`) stays blocked after a
  cooked `^C` until `^D`. Pre-existing.
- Typeahead during a busy run is echoed, then dropped at run end; bash hands
  it to the next prompt.
- Raw→cooked with unread raw bytes: Linux makes them one readable line; rifty
  serves them chunk by chunk.
- `tty-keys` parity drives keys through a step frame on the control port and
  folds `\r\n`; the kernel → `runForegroundChild` → pty-server path and
  mode-frame/key races are covered only by unit and browser tests.

- #915 R2 nits:
  - the echo decoder drops a leading UTF-8 BOM (`\uFEFFx⏎`: Node echoes the
    BOM; reads equal);
  - a `^S` refusal is printed before the echo of the same write's earlier keys;
  - n_tty overflow drops a byte for a refused key (`^Z`/`^\`/`^S`) on a full
    4096-byte line;
  - `tty.ReadStream.prototype.setRawMode` is not enumerable (Node: enumerable);
  - `mouse-demo` reads without `ctx.signal`, so `ProjectTerminal.stop()` waits
    for a key or the session close;
  - the prompt column (`noteOutput`, canon column) has no test of its own.

## Options or Next

Job control needs background jobs with stopped state (`shell/background-job-*`)
first; SIGQUIT and flow control follow the same signal delivery as
`terminal/catchable-sigint-in-terminal`.

## Reversibility

REVERSIBLE backlog wording; each behavior needs its parity row first.
