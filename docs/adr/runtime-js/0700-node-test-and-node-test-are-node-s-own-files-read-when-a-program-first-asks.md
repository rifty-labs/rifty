# ADR 0700: node:test and node --test are Node's own files, read when a program first asks

Status: Accepted
Date: 2026-12-27

> TL;DR: `node:test`, `node:test/reporters` and `node --test` run Node v24.16.0's `lib/internal/test_runner/*`,
> edited only by ADR-0636's rewrite and one `toSorted` (past ADR-0469's floor), over rifty bindings: one file (193 KB, 47 KB gzipped) read when a program first
> asks. Coverage, snapshots, watch, module mocks and reruns are refused by name.

## Context

Package suites use the built-in runner. What a user reads is its whole surface: order, nesting, hooks,
cancellation, five reporters, exit code, mocks and mocked timers. A hand-written runner re-derives all of it and
stays behind; Node's files are ~6000 lines that already are the contract.

## Decision

1. **Node's files**, through ADR-0580's conveyor, on ADR-0640's road (`asset-file.ts`). `inspect`, `assert`, the glob,
   validators and error classes are the realm's one copy (ADR-0661); the generator lists every other id upstream
   reads (`EXPECTED`), so a new read is drift, not a silent `undefined`.
2. **One runner per program** (`WeakMap` by its startup options): a shared realm runs several programs, each with its
   own root test. It imports through the loader of the program it was made for (`groupHooks.programLoader`).
3. **Which test a callback belongs to.** Node's harness follows async ids in a `createHook` `init`. Here the runner's
   own resources have a number and the async frame (ADR-0636) carries it. Private: the public `createHook` stays as it
   was. An error thrown in a timer reaches the test that set the timer when `uncaughtException` listeners run in the
   store the error came from.
4. **Stacks.** Node leaves `node:internal/…` frames out of its own errors; the runtime's frames have the names of
   its scripts, so a frame from the directory rifty's files are served from is left out with them.
5. **A process per file** is Node's default and stays the default, on no-COI too (its children need the rifty Service
   Worker). Without one `node --test` is refused at once and names `--test-isolation=none`; `run()` in a program fails
   each file with the same name, as any child there.
6. **Refused, each by name, when used**: coverage as Node reports a coverage it cannot start (the tests run, a warning
   names the gap, exit code 1); snapshots at the assertion, `mock.module` at the call; `--watch` and
   `--test-rerun-failures` at the command line. Loading `node:test` refuses nothing.
7. `node:test` and `node:sqlite` are builtins only with the scheme, as in Node.
8. The isolate guest does not carry it: its bundle would hold the whole file, and a guest there is a service, not a
   suite. `node:test` is absent there, as any builtin the guest does not list.

## Rejected

- A runner of our own, or a registry package over the VFS: another behavior under Node's name.
- In the start bundle: every program pays for it.

## Consequences

- A Node upgrade regenerates the file; `check:node-test-drift` holds the pins.
- A suite is as slow as the start of a process per file (`backlog/perf/node-process-start-segments`).
