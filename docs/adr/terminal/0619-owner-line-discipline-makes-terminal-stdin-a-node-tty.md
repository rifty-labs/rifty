# ADR 0619: Owner line discipline makes terminal stdin a Node TTY

Status: Proposed
Date: 2026-12

> TL;DR: one line discipline per Workbench terminal run, in the owner, owns
> raw/cooked state, echo, ISIG and EOF; a process whose fd 0 is that terminal
> gets a real `tty.ReadStream` whose `setRawMode` posts `control:tty-mode` to
> its parent; mode restores on child exit and run end.

## Context

Prompts (`@clack/prompts`, Inquirer) need Node's PTY stdin: `isTTY`,
`tty.ReadStream` identity, `setRawMode`/`isRaw`, unbuffered unechoed keys and
literal `\x03` in raw mode. ADR-0122/0230 forward busy keys as raw bytes with
`stdinIsTTY: false`, no echo, no line buffering, Enter as `\r`, Ctrl+C always a
page-side signal, Ctrl+D a plain byte. Supersedes the deferrals of ADR-0122.

Live Node 24.16.0 under a Linux PTY (evidence
`rifty-npm-pnpm-research/terminal-tty/`): cooked = echo, `\b \b` erase,
ICRNL, `^D` flush/EOF, `^C` → SIGINT; raw = one chunk per key, no echo, ONLCR
kept on output; Node restores the mode on every exit but SIGKILL; interactive
bash restores after a signal death; piped/redirected stdin has no `isTTY` and
no `setRawMode`.

## Options considered

- Page (`RiftyTerminal`): `ProjectTerminal.write` callers bypass it; mode must
  be mirrored page-side — two copies of one state.
- Reading process: `^C` must act when nobody reads; echo/ISIG belong to the
  terminal, not a reader.
- Chosen: owner `PtySessionActor` run, which already owns stdin, output order,
  abort and run end.

## Decision

- `TerminalLineDiscipline` (`@riftydev/shell`) is the run's sole tty state:
  cooked by default, a byte-level port of n_tty's receive/eraser/echo/overflow
  (`drivers/tty/n_tty.c`), never a re-derivation: INTR → echo `^C` + run abort
  (today's SIGINT path); EOF, ERASE, KILL, WERASE, LNEXT, REPRINT, ICRNL,
  ECHOCTL, column/tab bookkeeping, echo through the run's terminal output.
  Raw: bytes pass unchanged. Switching to raw releases the pending cooked line.
  A mode switch clears the line marks (n_tty_set_termios): unread input is one
  run, an EOF mark its NUL; back in cooked that run is one line, a trailing NUL
  dropped. Any read takes ≤ 65 536 bytes.
  `end()` (SDK/host input end) releases a pending line as `^D`, then EOF.
- Busy page input of a typed line's run sends `\x03` as a byte; a run that
  does not read the terminal gets Ctrl+C as `onSignal` (stop), as on main.
  `ProjectTerminal.stop()` stays the out-of-band kill.
- `pty:stdin` data and EOF ack on discipline acceptance (a PTY master write
  returns before the program reads: 0.1 ms vs read 1.25 s later). One account:
  past 65 536 slots held unread (released bytes, the pending line, a cooked
  EOF mark, the input end) the writer waits; acks leave in frame order
  (property test: acked − read ≤ 65 536, fixed seeds). INTR acts on receipt;
  its flush releases held acks. A full 4096-byte cooked line replaces its last byte with each further
  one (n_tty overflow).
- A shell stage gets the discipline as `ctx.terminalInput` only when its stdin
  is the terminal; executors derive `stdinIsTTY` from it. A run's stdin is the
  terminal only by opt-in (`ProjectTerminal.run(line, { stdinIsTTY: true })`,
  `pty:exec stdinIsTTY: true`), and one caller opts in: the interactive terminal
  running the line the user typed. Every other run (project runtimes, agent
  shells, SDK `terminal.run`) reads a pipe, as on main; a tab busy with one (an
  agent line) sends it keys as pipe bytes and Ctrl+C as SIGINT (`onSignal`), as
  on main. The typed line's run gets every key, Ctrl+C too, through the
  discipline. Callers and keys: `tests/integration/terminal-stdin-callers.test.ts`.
- runtime-js: real `tty.ReadStream`/`WriteStream` classes; TTY stdio are their
  instances; `setRawMode` sets `isRaw` synchronously and posts
  `control:tty-mode {raw}` on the process-control channel. Latency equals
  typeahead: input processed before the frame counts as typed before the call.
  A TTY fd 0 is read-write (Node's tty handle): `process.stdin.write` and
  `fs.writeSync(0)` go to the terminal through fd 1 or 2, whichever is it. The
  shell never redirects stderr, so a stage with stdin or stdout on the terminal
  has a TTY stderr.
- Input moves on the child's read (2026-12, backlog `terminal/stdin-read-demand`):
  the discipline is the one buffer. The foreground child's kernel `WorkerInput`
  reads the discipline (`attachStdin`, `StdinReader.read(signal, length)`) only
  while a reader asks: a blocking `readSync(0)`, or a poll that found nothing
  (a flowing stream, `fs.read(0)`, an inheriting child) until it stops
  (`unwant`: readStop/pause). A blocking read replaces the poll (the blocked
  guest's stream asks again when woken). One read in flight, of the reader's
  length (another length withdraws it and asks again; n_tty leaves the rest of a
  line); bytes released before a withdrawal reach that child (Node: its stream
  buffer). A source answering more than asked (`< file`) is held as a write, the
  pipe copying ≤ 65 536 (ADR-0542). A blocked spawnSync parent asks for nothing;
  its child reads the shared input. Exit, abort or detach withdraws the read
  in flight, then the mode seen at spawn is restored; run end resets to cooked.
  A cooked `^D` (n_tty's EOF mark) answers one read with EOF, the next asks the
  terminal again (Node: `0`, then the next line); a flowing stream ends at it,
  `fs.read(0)`/`readSync(0)` go on. A hang-up answers every read with EOF.
  Not Node's, declared: `setRawMode` travels on the control port, a read on the
  sync RPC, unordered at the owner, so a read right after `setRawMode` may be
  served cooked (`x^D` then raw `readSync(0)`: Node `7800`, rifty `78` or
  `7800`); async `inherit` and
  sh's children copy the parent's input; a flowing stream's demand stands while
  its JavaScript runs, so a line then typed moves to it even if it pauses or
  exits before yielding (Node: the tty keeps it).
- Closing a busy terminal tab hangs up its run (#928, compat process.md): the
  way out of a raw program that ignores `^C`.
- Named gaps (compat): guest SIGINT handlers, job control (`^Z`), `^\`, flow
  control, `stty`, `new tty.ReadStream(fd)`, `net.Socket` identity, raw mode
  in a `spawnSync` child on the inherited terminal (no owner applies its
  mode: `NotImplementedError`). No-COI has
  no Workbench terminal; its processes keep pipe stdin (non-TTY, as Node).

## Replaces (contract change toward Node)

- ADR-0122 "busy Ctrl+C stays `SIGINT`" and "defer `tty.setRawMode`, literal
  ETX raw mode": busy `^C` is a byte to the discipline — SIGINT when cooked,
  `\x03` when raw.
- ADR-0122 "terminal typing may arrive one key at a time" and ADR-0230
  "`setRawMode`, byte backpressure/line discipline remain gaps": a terminal
  stdin is cooked (line-buffered, echoed) until the program sets raw mode.
- ADR-0230 pump acks: data/EOF ack on terminal acceptance, not on child read.
- ADR-0230 foreground pump (read → write → await): gone; the child's input reads
  the terminal on its own demand.
- Each test written against the old contract changes only with a live-Node PTY
  line (evidence dir): the pty-server ack test, the `setRawMode` gap tests, the
  `mouse-demo` test, and two e2e guest programs (Tab-stdin, cli-report
  handshake) that stall until Enter on Node's PTY and now call
  `setRawMode?.(true)`, assertions unchanged.

## Consequences

- Busy input becomes cooked by default (Node's); programs wanting keys or mouse
  bytes set raw mode, including the shell's `mouse-demo`. Echo moves: cooked
  input is echoed by the owner discipline (before: nobody); raw is unechoed, so
  readline's terminal mode (raw + its own echo) looks as before.
- Parity `tty-keys` cases run Node under a real PTY against the real discipline
  plus runtime process; seeded generated key sequences
  (`tty-keys-differential.ts`) compare echo and reads over every control the
  discipline claims, across raw/cooked switches (pending line and LNEXT) and
  with INTR ending a write (n_tty's isig drops that write's unflushed echo);
  browser proof types real keys. Excluded from generation: refused keys
  (compat gaps), INTR after a released line in its write (its flush races
  Node's reads on Linux) or after START (`^Q`, whose echo flush races INTR's),
  and bulk erase/reprint past n_tty's 4096-byte echo buffer (Linux drops echo
  by timing; rifty echoes all).
