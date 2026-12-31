---
area: kernel
status: draft
title: A program dead of a signal keeps its realm while its descendants end, behind a border of guards
created: 2026-12-24
why: the realm carries what its descendants inherited and settles them, so a dead parent cannot be ended, and every way out of its code is guarded instead (`assertGuestAlive`); the guards are a list, and a way or a held thing nobody listed is a wrong result in a child
user_story: As a developer whose script starts a server and has no signal listener, I want the script gone at Ctrl-C while the server shuts down, but its Worker lives on and can still use CPU
sources: [ADR-0651, ADR-0666, docs/public/compat/process.md]
code: [packages/kernel/src/shared-globals.ts, packages/kernel/src/process-signals.ts, packages/runtime-js/src/builtins/host-async-keepalive.ts]
---

## Context

PR #1090, 2026-12-24. Two review rounds found the same class: first what woke a dead parent, then what it
still held (a waiting read of fd 0, an sqlite lock, the log file behind a child's stdout). Each is closed
and has a row in `tests/browser-unit/terminal-signals.spec.ts` (`wakes.cjs`, `held.cjs`).

## What removes the border

Its children's Workers are the host's since ADR-0666. What still keeps the dead realm is listed in
`kernel/inherited-output-passes-through-its-parent`: an inherited fd 0, 1, 2, a child's listening
and terminal mode frames, and a child's end, which the parent settles.

With these gone a process with no listener is ended at the signal, and `dyingOf` with its waiting and
the shared word go. `assertGuestAlive`, `atGuestDeath` and `isGuestDead` stay (corrected 2026-12-27):
the border has users this does not remove: the no-COI owner's program at the page's stop before its final
flush (ADR-0697), and a no-COI project command that ended with work still pending (`no-coi-project-command.ts`,
ADR-0594 §7). They go once a program there runs in a realm of its own, apart from the store's and the line's (the
page then terminates that realm). The rows stay: they are Node's readings, not the border's.
Until then a new user or guard is a correction in ADR-0651; a rare case is a compat line.
