---
area: net
status: draft
title: "no-COI: a `ws` client does not reach a server in another process"
created: 2026-12-25
why: without cross-origin isolation a forked worker or a second command gets NotImplementedError from a WebSocket server of the project; Node connects
user_story: As a developer whose page cannot send COOP/COEP, I want my forked worker to talk to my `ws` server, but today the client is refused by name
sources: ["PR #1377 review, 2026-12-25: Chromium against Node v24.16.0"]
code: [packages/net/src/http/client.ts, packages/net/src/registry.ts, packages/runtime-js/src/ipc/no-coi-child-worker.ts, packages/workbench/src/workers/no-coi-project-command.ts, packages/workbench/src/workers/no-coi-program-core.ts, packages/workbench/src/workers/resident-node-entry.ts]
---

## Context

The bridge itself works there (`client-upgrade.ts`, tried in #1377). What does not is the life of a
process: its realm is not its own, or its drain does not ask `portsHoldLoop()`. Measured with the refusal removed:

- a fork with only a listening server or an open connection exits with 0: both drains of
  `no-coi-child-worker.ts` pass no `hasRef`. So does a forked server today, without any client.
- `process.exit()` with a connection open: the next command of the realm never finishes.
- an `unref()`ed connection outlives its command; its data runs that program's listeners inside the
  next command.
- `runBin` ends before the reply and leaves the connection to the next command as well.
- `startBin` that waits for a message before it listens: `exited with code 0 before it listened`.

## Next

One rule for all four launchers: the drain asks `portsHoldLoop()`, and a realm with any connection
open at the end, `ref()`ed or not, is retired. Then the refusal in `client.ts` goes. Rows: one per line above.
