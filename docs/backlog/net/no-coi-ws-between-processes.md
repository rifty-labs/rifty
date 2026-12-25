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
process in a realm it shares. A child, `runBin` and a project command's `node` ask `portsHoldLoop()`,
and one that leaves a connection open, `unref()`ed or not, costs its realm (#1475, #1491). Left,
measured with a server and its client in one program:

- `startBin` that waits for a message before it listens: `exited with code 0 before it listened`
  (measured in #1377).

`openProgramNet().end()` does not see, so the Worker goes on with them (review of #1475):

- an upgrade to an external host: its socket has no `LoopHandle`, and `unref()` on it does nothing.
- a request answered in full whose body still arrives: its listeners run in the next program.
- an `http.get` to a server of another realm that outlives the command (a child the page started): its
  answer, too (review of #1491; the command's own children die with it).

And it closes too much: `closePaths` (`path-socket.ts`) knows no `before`, so the end of any command
closes the page's own path sockets. It hits an SDK host that itself listens on a path
(`runtime.eval`, `net.createServer().listen('/app/page.sock')`): its clients get `ECONNREFUSED` after
`node -e 1`. The host's TCP ports stay (same review).

## Next

The rule of `runBin` (`openProgramNet()`) for `startBin` too. Then the refusal in `client.ts` goes. Rows: one per line above.
