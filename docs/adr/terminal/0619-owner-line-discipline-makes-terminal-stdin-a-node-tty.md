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
  `end()` (SDK/host input end) releases a pending line as `^D`, then EOF.
- Busy page input sends `\x03` as a byte; `ProjectTerminal.stop()` stays the
  out-of-band kill.
- `pty:stdin` data and EOF ack on discipline acceptance (a PTY master write
  returns before the program reads: 0.1 ms vs read 1.25 s later). Input past
  64 KiB unread, raw or cooked lines, holds the writer (live Node took 20000
  unread raw bytes without the writer blocking); acks stay in write order. As
  on a full pty, a key typed after a held write, `^C` included, waits with it;
  a flush releases waiting acks. A full 4096-byte cooked line replaces its
  last byte with each further one (n_tty overflow).
- A shell stage gets the discipline as `ctx.terminalInput` only when its stdin
  is the terminal; executors derive `stdinIsTTY` from it.
- runtime-js: real `tty.ReadStream`/`WriteStream` classes; TTY stdio are their
  instances; `setRawMode` sets `isRaw` synchronously and posts
  `control:tty-mode {raw}` on the process-control channel. Latency equals
  typeahead: input processed before the frame counts as typed before the call.
- Foreground child exit restores the mode seen at its spawn; run end resets to
  cooked. An exited child's pending terminal read is withdrawn
  (`StdinReader.read(signal)`), so the run's next reader gets those bytes.
- Closing a busy terminal tab hangs up its run (`ProjectTerminal.close()`):
  the way out of a raw program that ignores `^C`. It ends as a rifty kill
  (SIGTERM), not SIGHUP.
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
  discipline claims; browser proof types real keys. Excluded from generation:
  refused keys (compat gaps), INTR (its flush races Node's reads on Linux) and
  bulk erase/reprint past n_tty's 4096-byte echo buffer (Linux drops echo by
  timing; rifty echoes all).

## Amendment 2026-12: the terminal passes to children

Node: a child on `stdio: 'inherit'` (direct, through `sh -c`, under `npm run`)
shares the tty by fd — TTY fds, the terminal's size, SIGWINCH; its raw mode is
the terminal's. Its exit, SIGINT or SIGTERM resets the mode it found before its
first change (libuv `orig_termios`, per process); SIGKILL/SIGHUP/SIGQUIT leave
the terminal raw and the parent's `isRaw` false; `setRawMode` to the current mode
changes nothing (`uv_tty_set_mode`), even under a raw parent (evidence
`terminal-tty/inherit/`).

- A spawning process gives a child whose fd 0/1/2 is its own terminal fd the TTY
  bootstrap (size from its stdout) and binds it: resizes forwarded, the child's
  mode frames re-posted on its own control channel tagged with the child's pid,
  a descendant's passed as tagged, a reset frame `{raw: null, pid}` at an exit
  that resets, nothing after the child's end (exit or peer death).
- `sh` (a host program in its caller's realm) takes the terminal from its caller
  and hands it to its stages and their children the same way.
- The owner keeps one mode per pid from before that pid's first change; a reset
  restores it. The root's exit still restores the spawn-time mode.
- `setRawMode` posts only on a mode change.

Rejected: a kernel federation RPC from the descendant straight to the owner
(the `control:listening` precedent). It travels on a different channel than the
root's own frames, so a root's `setRawMode` and a child's could be applied out
of the order they happened in; hop-by-hop frames stay FIFO per channel.

Not covered: the dev-server launch (`npm run dev` → `stdinIsTTY: false`, its
own child config); a `spawnSync` child, whose blocked caller cannot relay,
refuses raw mode (named gap above), and so do its descendants.
