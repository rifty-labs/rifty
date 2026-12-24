---
area: kernel
status: draft
title: A program dead of a signal keeps its realm while its descendants end, behind a border of guards
created: 2026-12-24
why: the realm hosts the descendants, so a dead parent cannot be ended, and every way out of its code is guarded instead (`assertGuestAlive`); the guards are a list, and a way or a held thing nobody listed is a wrong result in a child
user_story: As a developer whose script starts a server and has no signal listener, I want the script gone at Ctrl-C while the server shuts down, but its Worker lives on and can still use CPU
sources: [ADR-0651, docs/public/compat/process.md]
code: [packages/kernel/src/shared-globals.ts, packages/kernel/src/process-signals.ts, packages/runtime-js/src/builtins/host-async-keepalive.ts]
---

## Context

PR #1090, 2026-12-24. Two review rounds found the same class: first what woke a dead parent, then what it
still held (a waiting read of fd 0, an sqlite lock, the log file behind a child's stdout). Each is closed
and has a row in `tests/browser-unit/terminal-signals.spec.ts` (`wakes.cjs`, `held.cjs`).

## What removes the border

Two things keep the dead realm:

1. It hosts its children's Workers and answers their requests. PR #1441 moves both to the realm that
   answers the parent's own requests.
2. A grandchild's inherited output is forwarded by it. PR #1441 adds that finding as
   `kernel/inherited-output-passes-through-its-parent`.

With both gone a process with no listener is ended at the signal, and `assertGuestAlive`,
`atGuestDeath`, `isGuestDead`, the shared word and `dyingOf` with its waiting go. The rows stay: they are Node's
readings, not the border's. Until then the border is not widened: a rare case is a compat line.
