# ADR 0691: A program of startBin that ends itself ends its Worker with an exit code

Status: Accepted
Date: 2026-12

> TL;DR: the drain that watches a `startBin` program until it listens goes on for its whole life. The program's end closes the no-COI Worker, and the sandbox tells it as `{ type: 'exit', reason: 'exited', exitCode }`.

## Context

A server that ended itself (`process.exit()`, `server.close()` with nothing left, a rejection nobody handles) went on serving in the no-COI tier: once its port was open nobody read the process's end. Its open answers waited for ever, natural `'exit'` listeners did not run, the page heard nothing. In Node the process, its port and its connections are gone at once.

## Decision

1. **One drain, no second watcher.** `resident-node-entry.ts` keeps the drain it starts the program with, as a COI program's does (ADR-0594). Until the port is live a port of the program holds the loop, whatever it is; then the program's own holds do (`server.unref()` lets it end).
2. **The Worker goes with the program**, as a process does, by the terminal frame it had (ADR-0423). The realm's locks go with it, so the port is free and what was open ends at its clients (ADR-0676). What the program wrote is saved before, within 10 s; storage that does not take it is told on stderr.
3. **The event tells how it ended.** `reason: 'exited'` with a number `exitCode`: by itself, also with 0, also of an uncaught error. No `exitCode`: the Worker crashed (`error`) or the host replaced it (`reset`). The words are `project.run()`'s. It was `error` for a crash alone, and nothing for the rest.

`restart()` starts the program again, `stopResident()` gives an empty Worker, both as after a crash. A command that finds the Worker gone gets an empty one, where after a crash the server is started again: this one has ended, and might do again what it did.

Rejected: keeping the Worker for the next program, as after `runBin`. A resident's realm is made for one program (`forgetSharedRealm`), and its connections end by the realm's end alone.

## Consequences

- On OPFS `restart()` and `stopResident()` report `unflushedWrites: true` after such an end, as after a crash: the Worker that could vouch is gone. The writes themselves were saved, or their failure is on stderr.
- While the last writes are saved (a moment; 10 s where storage stalls) the ended program's server may still answer.
- Proof: `tests/no-coi/no-coi-resident-self-exit.spec.ts`, twelve ends beside live Node, a rifty gap, storage that stalls. The drain looks at the loop every few ms while the server lives, as for any program.
