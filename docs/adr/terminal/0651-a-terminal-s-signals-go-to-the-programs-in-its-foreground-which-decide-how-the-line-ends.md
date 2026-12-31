# ADR 0651: A terminal's signals go to the programs in its foreground, which decide how the line ends

Status: Accepted
Date: 2026-12-23

> TL;DR: Ctrl-C and Ctrl-\ are SIGINT and SIGQUIT to every process of the foreground programs, with no time limit; a stop is SIGTERM and a closed tab SIGHUP, each with a hard end after 2 s

## Context

Every end of a run was one hard end of its Worker. `process.on('SIGINT')` never ran, so a server did
not close, a file was not flushed, Vite left its lock. Nothing told a Ctrl-C from a stop.

Node 24.16.0 under interactive bash 5.3 on a PTY: `^C` reaches the whole foreground group; a program
with a listener goes on, exits with its own status and the line continues (`&& next` runs); a program
that dies of SIGINT ends the line, status 130; a busy loop with a listener answers no `^C`, and `^\`
ends it (131).

## Decision

1. `ForegroundPrograms` is a run's list of the programs in its foreground. A program joins when its
   Worker is there and leaves when it ends. A key signals them, never the run. With none there (a
   builtin, a loop between two commands) the run is aborted: 130, as before.
2. The kernel's `ProcessHandle.signalTree` gives the signal to the program and to each descendant,
   every one with its own listener or default action. The root's ledger knows what each catches
   (ADR-0666 §2).
3. The last program of the foreground that dies of SIGINT aborts the run, as bash drops the line.
4. No time limit on a key. The way to end a stuck program is `^\`: SIGQUIT, which almost nothing
   listens for. If a program listens for that too, closing the tab ends it.
5. Ends the user did not type have a limit, since something waits for them: `run.stop()` is SIGTERM, a
   closed terminal or project SIGHUP, and `STOP_GRACE_MS` (2 s) later SIGKILL. The run is aborted at
   once, so its line does not go on.
6. Page: `ProjectTerminalRun.signal('SIGINT' | 'SIGQUIT')` for a run that does not read the terminal,
   `\x03` and `\x1c` through the line discipline for one that does. The dev server's run takes both.

Rejected:

- A hard end some seconds after Ctrl-C: it cuts a server that drains its connections.
- A second Ctrl-C as the hard end: Node calls the listener again, and programs count on it.
- The signal to the program alone, leaving children to it: `npm run`, `concurrently` and
  `spawn(…, { stdio: 'inherit' })` rely on the group.

## Consequences

- A process with no listener whose descendant caught the signal is dead at once, as in Node, but stays
  in the table until that descendant ends: its realm carries their inherited output and settles them.
  Its code cannot be stopped
  (a browser promise resumes it), so the border is its ways out: one realm-wide state (`guestDied`,
  `assertGuestAlive`) that each bridge asks first: files, sqlite, output, processes, signals,
  IPC, `exit`, `fetch`, channels to other realms (ports, loopback, `WebSocket`); the call
  unwinds, an uncaught error means nothing, the status is that of the first signal, and a later one is
  taken as by a zombie. The host sets it in the Worker's output state, which a program in the middle
  of a computation reads; it hears no message. The realm's work for live descendants takes the same
  channels and never asks. What the process held, they get as the OS would give it: a waiting read of
  fd 0, sqlite locks, ports, the file behind a child's fd. Rejected: silencing each thing that can wake
  a program (the list is never full), and an empty child or stream as the answer (the program's
  TypeError on it ended the children). A `sh` drops the rest of its line. Children started in the
  meantime are not waited for.
- That border is temporary. It stands while a parent's realm carries its children's inherited output,
  ports and end, and goes with that
  (`docs/backlog/kernel/dead-parent-border-goes-with-direct-fds.md`). Until then it is not widened: a
  rare case is a compat line.
- A `sh -c` line typed in the terminal has no process; `runForegroundSh` ends it as one (dash has no
  listener): 130 or 131, the rest of its line dropped, also when its program exits 0. What it `exec`s
  joins the foreground in its place, so that program's own end counts.
- `npm install` while a package's script runs is one program of the foreground: the key goes to the
  script, npm outlives it, reports the signal and exits 1 (`runCapturedShellCommand`). Between scripts it
  is a builtin: the key ends the line.
- A program that exits in its SIGINT listener while a child still runs its own cuts that child, as any exit here ends the children. In Node the child finishes as an orphan.
- `node server.js | cat`: only `node` gets the signal. bash also ends `cat`, which loses the last lines.
- The hard end of a background job at a closed tab is still SIGTERM, with the same 2 s.

## Corrections (active)

- 2026-12-27 — ADR-0697: the border has a user besides the dead parent, the no-COI owner's program at the page's
  stop before its final flush; that realm then lives only for the flush and is always terminated after it.
  (Another since 2026-12-28, ADR-0594 §7: a no-COI project command that ended with work still pending; its realm
  runs the rest of the line, then is replaced.) This correction widens it by its user; by one guard: a channel of rifty's own opened after a death is refused
  (`hostChannel`), so "channels to other realms" holds for one opened later too; and by the dead parent's
  letting go of its child's IPC reaching the owner's child, whose handle is the kernel's same-realm kind (the
  hook ended only a `worker` handle's; the decision's sentence covers both). The premise in `hostChannel`'s code, one opened later "takes a timer to
  be of use", is false in a realm without a table of ports (no-COI; measured in the owner): a loopback
  request sends its frame without one. In the terminal it held: `wakes.cjs`'s loopback `fetch` to its child's
  port sends nothing without this guard too. Not widened: no other way out asks
  anew (the guards are the existing `assertGuestAlive` callers, `hostChannel` and, at that stop, the owner's fs mirror), no at-death hook is
  added, the realm's own work still never asks.
