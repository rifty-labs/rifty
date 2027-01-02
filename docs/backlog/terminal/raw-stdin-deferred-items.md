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
loud refusal with input kept (live Node: `^Z` stops the job, `^S` stops output
until `^Q`): job control and process groups
beyond the single active run, output flow control, and termios
changes (`stty`, `tcsetattr`-style modes beyond raw/cooked). `^C` and `^\`: ADR-0651.

Smaller TTY deltas found in the #915 review (none in its parity rows yet):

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
- TTY `getColorDepth`/`hasColors` and console colour: `terminal/console-auto-colour`.
- A shell builtin blocked in `stdin.read()` (`cat`) stays blocked after a
  cooked `^C` until `^D`. Pre-existing.
- Typeahead to the next prompt (PR #965; readings
  `rifty-npm-pnpm-research/terminal-tty/typeahead/readings.txt`, bash 5 under a
  PTY) — differences left, each beside bash's reading. An alternative that
  closes the in-transit ones (the ended run's discipline taking writes until a
  drain marker) is branch `t3/typeahead-owner-drain` (#965 round 3: its own
  lifecycle had more failure paths than it closed):
  - raw `0x03` left by a raw program: bash's readline rings BEL and ignores it
    (`raw-^C-left`); the playground drops it silently (no BEL);
  - raw `^D` left on an empty line: bash prints `exit` and exits
    (`raw-^D-left`); the playground editor's `^D` is delete-char, live too
    (pre-existing editor difference), so nothing happens;
  - a handed Tab (`tab-ahead`: bash completes `ech⇥` to `echo `): the
    playground's Tab opens its completion menu, live too, and later handed keys
    go to the editor, not the menu (`ech⇥Z⏎` runs `echZ`);
  - keys in transit at the run's end (the owner refuses them: the run ended)
    are the prompt's keys, as if readline had already taken the terminal: the
    editor applies its erase/kill/Enter; an INTR among them discards all handed
    before it (`^C-after-end`) but echoes no `^C` and draws no fresh prompt
    line; a `^D` among them is the editor's key (delete-char). bash in that
    window: n_tty cooked until readline's ICANON-off switch, so they are echoed
    as typed, erase/kill applied by n_tty, a `^D` an EOF mark readline reads as
    NUL, a no-op (`ctrlD-ahead`): the same line, a different echo;
  - a write whose fate the page cannot know (its 60 s ack deadline passed, a
    transport error, an owner refusal other than "the run ended") drops the
    run's whole typeahead, as main dropped all of it: the page cannot say what
    was typed after it (fault row «ack-timeout»). bash has no such state: a pty
    write blocks, it never fails;
  - a stopped run (Stop, `ProjectTerminalRun.stop()`/`close()`) hands nothing,
    as main: the owner's unread lines and pending writes are dropped (writes
    rejected), and keys typed until its exit are refused. bash: a kill does not
    flush the tty, the next prompt runs them (`kill-fg`, `term-fg`, `intpg-fg`).
    Way to close: hand a stopped run's input over when its signal reached the
    owner and it exited normally, rejecting input when the signal fails (#965
    decision 207 option 2); it keeps writes queued between Stop and exit, a
    window where main rejects at once. A `^C` typed in the tab is a byte through
    the discipline, not a Stop: it keeps bash's `prompt-^C-then-line`;
  - a handed `ESC` before `⏎` replays as one Meta key (a literal newline in the
    editor); bash rings BEL and keeps the line;
  Not measured on rifty: a handed line longer than 4095 bytes through the
  playground editor (the discipline hands 4095 + NL, as bash's `long-line`,
  unit row); bytes typed while the prompt redraws;
  typeahead past a background job's start.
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

- An embedder's own command or stdin (`@riftydev/shell`, `main` 3bf532dad0, 3 runs, 2027-01-02; `timeout 9 cat`,
  `timeout 9 sh -c "read x"` end 130 and leave the next line):
  - a `shell.registerCommand` command that awaits `ctx.stdin.read()` without a signal, as `timeout 9 <command>` at the terminal:
    Ctrl-C does not end the line; the next line typed goes to that read, nothing is left for the prompt, then the line ends 130
    (`timeout 0.03`: 124). Without `timeout` and under `timeout 9 env` it ends 130 at once;
  - `Shell.run` with a stdin source whose `read()` ignores the read's signal: Stop does not end `cat` or such a command, not
    in 1 s, until the source closes; then 130.

## Options or Next

Job control needs background jobs with stopped state (`shell/background-job-*`)
first.

## Reversibility

REVERSIBLE backlog wording; each behavior needs its parity row first.
