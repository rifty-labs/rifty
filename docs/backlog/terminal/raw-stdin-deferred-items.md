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

- `^D` on an empty line ends the child's stdin for good: owned by
  `terminal/stdin-read-demand`.
- `tty.isatty(0)` stays true after `fs.closeSync(0)`; `fs.fstatSync(0)` is a
  FIFO, not a character device, when the terminal is set after process start
  (the in-process parity runner's late bootstrap; a Workbench program sees a
  character device).
- A non-TTY stdin keeps an own `isTTY: false` (Node: absent). Pre-existing.
- A TTY stdin written after `^D` ended input and its write side ended fails
  `ERR_STREAM_WRITE_AFTER_END`; Node fails `EPIPE` (`net.Socket`
  `writeAfterFIN`, installed at `'end'` unless `allowHalfOpen`). Pinned in parity
  `process/tty-stdin-write-after-end`. A pipe stdin (not a TTY):
  Node's late write fails `EPIPE` and `stdin.write` changes identity at `'end'`;
  rifty keeps one `write`, as main (`identity` Node false, main and 9f249596d true:
  `rifty-npm-pnpm-research/terminal-tty/r6-fix/access.txt`; `EPIPE`:
  `terminal-tty/review/r5-codex/other.txt` pipeWrite).
- A TTY `process.stdout`/`stderr` lacks `getColorDepth`/`hasColors` (`undefined`;
  Node functions) and `console.log` never colours. Node 24.16.0 under a PTY: no
  `TERM` → depth 1, plain; `CI=true GITHUB_ACTIONS=true` → depth 24, `true` printed
  `\x1b[33mtrue\x1b[39m` (`rifty-npm-pnpm-research/terminal-tty/r6-fix/colors.txt`;
  surfaced by #915's `tty-stdin-ref` row red in CI). main defines neither method.
- A shell builtin blocked in `stdin.read()` (`cat`) stays blocked after a
  cooked `^C` until `^D`. Pre-existing.
- Typeahead during a busy run is echoed, then dropped at run end; bash hands
  it to the next prompt. The everyday face: the next command typed while
  `npm install`/`npm run build` runs. Next PR after `terminal/stdin-read-demand`
  PR 3 (no descendant takes a line it does not read; pinned declared e2e
  `terminal-stdin-read-demand` «dropped at run end»). Measured:
  - rifty (playground, `node build.cjs` and `npm run build`, `echo TYPED⏎`
    typed while it runs): echoed, the next prompt starts empty, nothing runs.
  - bash under a PTY (interactive `bash --norc`, `npm run`; 1 run each,
    `rifty-npm-pnpm-research/terminal-tty/stdin-pull/node-readings.txt`
    «typeahead to bash's next prompt», `npm-run/prompt2.py`): a line → the next
    prompt runs it (3/3); a partial line (no ⏎) → the next prompt's editor
    holds it, ⏎ there runs it; two lines → both run, in order, at two prompts;
    `echo X⏎^C` → `^C` flushes the queue (n_tty ISIG): nothing runs; `^C` then
    a line → that line runs. Not measured: raw bytes left by a raw program;
    a line longer than the client editor's buffer; bytes typed while the
    prompt redraws; typeahead past a background job's start.

  What the mechanism has to decide:
  - where unread bytes sit when a run ends: the run's discipline
    (`pty-server.ts`, one per `pty:run`) dies with it today; its cooked
    canon line (partial) and completed lines both exist there;
  - who owns them between runs: the discipline outliving the run (one per
    session, the prompt reads it as a reader) vs handing the rest to the
    client's line editor at run end (a frame; cooked lines become prompt
    input, a partial line the editor's buffer);
  - `^C` while a run is busy flushes what was typed before it, not after;
  - raw mode at run end (a SIGKILLed raw program): what the prompt gets.
- `tty-keys` parity drives keys through a step frame on the control port and
  folds `\r\n` on both sides (the in-process program has no ONLCR), so an echo
  losing its CR passes there: the discipline unit rows pin `\r\n` in every echo
  (`terminal-line-discipline.test.ts`). The kernel → `runForegroundChild` →
  pty-server path and mode-frame/key races are covered only by unit and browser
  tests.

- #915 R2 nits:
  - the echo decoder drops a leading UTF-8 BOM (`\uFEFFx⏎`: Node echoes the
    BOM; reads equal);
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
