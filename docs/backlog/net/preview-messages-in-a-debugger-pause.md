---
area: net
status: draft
title: A preview page loses WebSocket messages that come while a debugger pauses it
created: 2026-12-28
why: a frame of the bridge that comes in the pause is gone, so the page's socket stays CONNECTING or misses a message; Chromium's own WebSocket misses none
user_story: As a developer who runs Playwright against a rifty preview, I want every WebSocket message to come, but today those sent while the page opens a window may be lost
sources: [docs/backlog/net/reference/preview-messages-in-a-debugger-pause.mjs, "Chromium 148.0.7778.96, 2026-12-28", PR 1844]
code: [packages/net/src/ws/browser-client-script.ts, packages/net/src/cross-realm/loopback.ts]
---

## Context

The bridge's frames reach the page over a `BroadcastChannel`. Playwright holds each new window at its start,
and Chromium pauses the pages of that process with it. A message that comes in the pause is dispatched, and
no listener of the page runs. The reference script, a Worker that sends 400 messages while the page opens windows:

| | `BroadcastChannel` | `MessagePort` |
|---|---|---|
| Playwright, two runs | 382, 384 | 400, 400 |
| the same Chromium, no debugger, two runs | 400, 400 | 400, 400 |

It takes a debugger. A Worker of another page sends 400 messages, 5 ms apart (Chromium 148, 2026-12-29; two runs each, the last two rows one):

| The page meanwhile | heard by the page | by its Worker |
|---|---|---|
| `alert`/`confirm` for 1 s, of its own, of its frame or its parent; busy for 1 s; a synchronous `XMLHttpRequest` of 1 s; frozen for 1 s | 400 | 400 |
| Playwright, 20 windows opened | 391, 395 | 400 |
| frozen for 25 s (`Page.setWebLifecycleState`), a Web Lock held | 400 | 400 |
| a breakpoint for 1 s | 200 | 400 |

So a visitor loses none; a developer who stops the page in DevTools does. A computer's sleep is not measured.

The page that bridges a port hears by a Worker of its own and loses none (ADR-0740): the requests of a preview and
the `open` of its sockets come through a pause. Left is the page of the program: its `WebSocket` hears the server over a
`BroadcastChannel` of its own (`browser-client-script.ts`). An `accept` or `open-ack` lost there leaves it CONNECTING, a
`msg` is gone and nobody is told. Its script has 40 characters left of its 13 900 (C09), and its page may have a policy
that forbids Workers.

A page that may start no Worker loses the frames of its bridges as before: a `GET` or `HEAD` without the head of its answer is
asked again, once, anything else gets `502 socket hang up` (ADR-0676). Without the `end` it waits for ever, without a `chunk`
the body is short; of a server that called `close()` meanwhile nobody answers, and an answer without a body is waited for.
Without a table of ports, where the port changes hands as the `accept` is lost, the next owner tells the page `again` (ADR-0731), and
both run the request.

Told `again` by the next owner of a port (ADR-0731) a client waits 100 ms for the `accept` of the last one, by the clock alone: where
that comes behind the `again` and a pause holds it for longer, the request runs twice. Seen only with a server made by hand.

`vfs-snapshot-port.ts` of the Workbench has channels in the page too; what a pause takes from them is not measured.

No match in `docs/backlog`, `docs/process/traps.md` or the declined concepts (searched: debugger, pause,
breakpoint, lost messages). `ws-bridge-flow-control.md` is of the same frames, not of their loss.
