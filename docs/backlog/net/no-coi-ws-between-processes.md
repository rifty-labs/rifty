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
process in a realm it shares. A child and `runBin` ask `portsHoldLoop()`, and a bin that leaves a
connection open, `unref()`ed or not, costs its realm (#1475). Left, measured with a server and its
client in one program:

- a project command that calls `process.exit()` with a connection open: the next command never finishes.
- an `unref()`ed connection outlives its project command; its data runs that program's listeners
  inside the next command.
- `startBin` that waits for a message before it listens: `exited with code 0 before it listened`
  (measured in #1377).

`openProgramNet().end()` does not see, so the bin's Worker goes on with them (review of #1475):

- an upgrade to an external host: its socket has no `LoopHandle`, and `unref()` on it does nothing.
- a request answered in full whose body still arrives: its listeners run in the next program.

## Next

The rule of `runBin` (`openProgramNet()`) for project commands and `startBin` too. Then the refusal in `client.ts` goes. Rows: one per line above.
