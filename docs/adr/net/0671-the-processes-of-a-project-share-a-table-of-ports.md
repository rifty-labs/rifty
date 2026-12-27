# ADR 0671: The processes of a project share a table of ports

Status: Accepted (ADR-0186 stays where there is no table: no-COI; §1's maker of the table: ADR-0688)
Date: 2026-12

> TL;DR: a `SharedArrayBuffer` says which run of which Worker has each port. `listen` takes the port with one `compareExchange` and has its answer before it returns; a dead process has no ports from the moment anyone knows of its end.

## Context

The port registry is one per realm. ADR-0186 kept two processes off one port by a broadcast `claim` and 100 ms of waiting for the owner's `claim-deny`. An owner that computed for longer did not answer: both listened, and a client reached either. Every `listen` waited the 100 ms, and a client told of the port in that time was refused.

In Node the kernel answers inside `listen()`, whatever the owner's thread does, and frees the port as the process ends.

## Decision

1. **One table, made by the Workbench owner Worker** (`createPortTable`), handed down in each Worker's first message as the page's heap limit is. One per origin, because an origin has one open Workbench (`rifty:workbench:v1`, ADR-0293): a second project cannot want the same port beside it.
2. **An owner is a run, not a pid.** A run is one start of one Worker: a slot of 4096 and how often that slot was used, so a number is not given twice where a pid can be. A cell of the 65536 holds the run's number and is changed by `compareExchange` alone. Nothing waits.
3. **A port is not freed by a walk over the table: its owner is marked dead**, once, by whoever knows first. The Worker marks itself as it seals its output (the process of a thread that ended may compute); its starter as it terminates it. A run whose starter is dead is dead too. What a dead run's thread still writes counts for nothing.
4. `listen(port)` and `listen(0)` take the port in their turn; `address()` is true from there, `'listening'` and `EADDRINUSE` come on the next tick. `listen(0)` looks from a random place of 49152–65535.
5. **A client asks the table too.** Nobody has the port: `ECONNREFUSED` at once. Someone has: it waits, and gets `ECONNRESET` once that run is no longer the owner. The owner has the port a moment before it hears its clients, so a request may be sent a second time, by one rule: **the run it went to still has the port and says, not having accepted it, that it never heard it.** That run answers in order, so what it heard it has accepted before. The client decides nothing, by a clock or else; in every other case it is reset. An upload goes to the run that had the port as it began. So every process answers for its ports from `listen` on, also a `worker_threads` thread, a synchronous child and a `node-server` entry that still runs, which had not.
6. Without a table (no-COI, where shared memory does not exist; a bare kernel Worker) ADR-0186's claim and the port's Web Lock (ADR-0180) stay.

Limits, both loud: 4095 processes and threads at one time (then `spawn EAGAIN`), and `EADDRINUSE` of `listen(0)` when the whole range is taken, as in Node.

Rejected:

- The port as a Web Lock (built, reviewed twice). Chromium keeps the locks of a Worker killed while it computes for 2 s and lets a lock go only after the turn that frees it. Telling a dead holder from a busy one took four more kinds of lock, and two orders of `listen` still differed from Node.
- The table in the kernel, by a sync RPC (ADR-0180 D1, ADR-0186 D1): the server's ancestor may be blocked in `spawnSync` and not answer.
- Freeing a dead run's ports by a walk: the next owner's cell could be hit.

## Consequences

- `listen` no longer waits 100 ms. The table is about 288 KiB per project. Its code is in the no-COI start set too (+1.7 KB min, ADR-0620): what starts a Worker asks for it.
- A preview is not an owner: every server it shows took its port by `listen` (ADR-0186 D5's exception is gone).
- Proof: `tests/browser-unit/port-owner.spec.ts` runs four programs in live Node and in rifty; `port-table.test.ts` has four threads that take three ports in turn.
