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
  terminal again (Node: `0`, then the next line): a waiting `fs.read(0)` takes
  it alone, else a flowing stream ends at it. A hang-up answers every read with
  EOF.
  Not Node's, declared: `setRawMode` travels on the control port, a read on the
  sync RPC, unordered at the owner, so a read right after `setRawMode` may be
  served cooked (`x^D` then raw `readSync(0)`: Node `7800`, rifty `78` or
  `7800`); once the stream ended, fd 0 reads 0 (Node: a line typed then,
  `EAGAIN` with none); a flowing stream's demand stands while
  its JavaScript runs, so a line then typed moves to it even if it pauses or
  exits before yielding (Node: the tty keeps it).
- Children share the parent's input (2026-12, PR 3 of the same item): a
  descendant's fd 0 is its parent's, read on its own demand, as Node's shared
  fd. A child's kernel `WorkerInput` attaches the parent's stdin reader
  (`INHERIT_STDIN`: `read(signal, length)`) as its source; that read joins the
  parent's descriptor-read FIFO (`fs.read(0)`), never holds the parent, and its
  withdrawal (child exit) unwants upward to the discipline. A host program
  (`sh -c`) reads that same source, or its own pipe (`StdinQueue`: reads take
  their length, leave on abort), and its children inherit it the same way; its
  own commands' reads leave when it is killed (they run in its process). So
  async `inherit`, sh's `node` children and grandchildren leave unread bytes
  for the next reader; one line reaches one of two readers; a terminal's `^D`
  answers one child read (#946's one-read EOF), a pipe's end ends it. Push
  inheritors are gone; the `spawnUnder` pump stays for same-realm children
  only (no Worker route: no on-demand inherited read). Not Node's: a child's read runs on its
  parent's thread (as every child RPC), so a parent busy in synchronous code
  delays it; the parent closing its fd 0 ends an inheriting child's input
  (Node: the child's fd stays open); no-COI children (a port, no demand) still
  copy ahead of their reads; bytes released to a child that dies before taking
  them are gone with it (Node: read by the child's syscall).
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

## Amendment 2026-12: the terminal passes to children

Node: a child on `stdio: 'inherit'` (direct, through `sh -c`, under `npm run`)
shares the tty by fd — TTY fds, the terminal's size, SIGWINCH; its raw mode is
the terminal's. Each Node process saves the mode at its start and its exit,
SIGINT or SIGTERM restores it through any TTY fd, changed or not (ResetStdio);
SIGKILL/SIGHUP/SIGQUIT leave the terminal as it is and the parent's `isRaw`
false. `setRawMode(false)` restores the mode from before that process's raw
(libuv `orig_termios`): raw again under a raw parent; `setRawMode` to the current
mode changes nothing (`uv_tty_set_mode`). Evidence `terminal-tty/inherit/`
(`node-child-reset-start.txt`, `node-child-raw-false-orig.txt`,
`node-root-false-after-kill.txt`).

- A process with a TTY fd posts `start` once its control channel is wired.
- A spawning process gives a child whose fd 0/1/2 is its own terminal fd the TTY
  bootstrap (size from its stdout) and binds it: resizes forwarded, the child's
  mode frames (`start`, raw true/false) re-posted on its own control channel
  tagged with the child's pid, a descendant's passed as tagged, `{raw: 'reset',
  pid}` at an exit that resets once the child started, nothing after the child's
  end (exit or peer death).
- `sh` (a host program in its caller's realm, no Node start/reset of its own)
  takes the terminal from its caller and hands it to its stages and their
  children the same way; a stage's fd 2 is sh's whatever its fd 1 is (sh moves
  no fd 2).
- The owner keeps per process the mode at its `start` (its reset restores it) and
  before its raw (its `false` restores it). The root's start is the spawn-time
  mode its exit restores.
- `setRawMode` posts only on a mode change.

Rejected: a kernel federation RPC from the descendant straight to the owner
(the `control:listening` precedent). It travels on a different channel than the
root's own frames, so a root's `setRawMode` and a child's could be applied out
of the order they happened in; hop-by-hop frames stay FIFO per channel.

Not covered: the dev-server launch (`npm run dev` → `stdinIsTTY: false`, its
own child config); a `spawnSync` child, whose blocked caller cannot relay,
refuses raw mode (named gap above), and so do its descendants.

## Amendment 2026-12-20: typeahead is the next prompt's input

Linux n_tty keeps input no program read; bash's readline reads it at its
ICANON-off switch as one raw run (lines, the pending line, an EOF mark as NUL),
and the line it runs gets the rest back at the ICANON-on switch as one complete
line. `^C` (ISIG) flushes the queue. Readings: `terminal-tty/typeahead/readings.txt`.

- The owner alone answers what is unread. A `stdinIsTTY` run's discipline
  outlives its exit (pty-server `#ending`), taking writes only, no reader, until
  the page's `pty:drain`; `pty:drained.unread` carries its `takeUnread` back
  (also after `pty:exit.error`: a line that fails leaves the rest). Writes after
  the exit pass it as during the run: echoed, cooked, an INTR flushes what
  precedes it (`^C-after-end`). With no reader left it holds no ack at the input
  bound (`outliveReader`): the prompt reads all of it.
- The marker is order, not time. ProjectTerminal keeps sending writes after the
  exit (one in flight; a Stop's pending ones too); once its queue is acked it
  calls `drainInput`, and pty-client sends `pty:drain` behind the run's last
  write on the one FIFO. The page counts no write: a timed-out one is rejected
  as before and its bytes, if they arrived, are the owner's to hand, once. Keys
  written after the marker are appended to the owner's answer; an INTR among
  them flushes all before it, as at the prompt. No timer decides anything.
- The prompt replays the run as keys, decoded per key (playground: RiftyTerminal,
  after the prompt; live keys wait behind, a live `^C` flushes them). A line it
  runs takes the not-yet-replayed rest as `typedAhead` in `pty:exec`, byte for
  byte; the new discipline holds it unechoed as one line. NUL and ETX are no
  keys to the prompt.
- A hang-up (tab close, owner death) aborts the discipline; an exit or a marker
  that crosses it hands nothing and leaves nothing pending.

Rejected first, now adopted in a narrower form: the discipline outliving its run
(one per session, the prompt a reader), rejected for two readers of one queue
across run boundaries, which need an ordering mechanism between the editor and
pty-server. Here the ended run's discipline has no reader: it takes writes
only, until the marker, and the marker rides their FIFO, so there is nothing to
order. The prompt still owns input between runs (it gets the bytes by value).
Rejected: the page handing on writes not acked (this PR's first form). Two
accounts of one byte run duplicate a write whose ack deadline passed after the
owner took it, and bytes in transit at the exit skipped the cooked discipline.
