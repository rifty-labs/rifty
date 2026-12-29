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

In rifty (`preview-fetched` under a CPU quota of 45 %): sockets whose upgrade the server had taken were
CONNECTING 8 s later, no `accept` heard.

Only a page loses them: paused for 900 ms it heard 40 of 100 sent, a Worker 100 of 100; over a `MessagePort` both all.
It is the pause, not the load: at 45 % and at 20 % of a CPU the page of `preview-fetched` lost nothing in Chromium by
itself (7 runs), and frames in every series under Playwright, up to 12 of its 50 addresses at 20 %.

The host's page loses them too. A request runs once for it (ADR-0676): without the head of its answer a `GET` or
`HEAD` is asked again, once, anything else gets `502 socket hang up`. Behind the head: without the `end` it waits for ever, without a
`chunk` the body is short and nobody is told.
Of a server that called `close()` with the request under way nobody answers the question: without the head, and
with no body behind it, the page waits for ever. Without a table of ports, where the port changes hands as the `accept` is lost, the next owner tells the
page `again` (ADR-0731), and both run it.

`preview-fetched` at 45 % of a CPU (`CPUQuota` of a systemd scope), three runs, one red: 20 exchanges of 365 requests lost the head of their answer; 18 were
answered at the second `GET`, one `GET` lost both and got the `502`. None ran twice for that. 14 of the 20 fell into a time
in which the page heard no tick of a Worker either; for 6 none is seen: a tick came every 10 ms, a shorter pause does not show.

Measured, not built: the page hears its channels through a small Worker that passes them on over a `MessagePort`. 100 of
100 in the pause, 3 to 5 ms to start, 0.03 to 0.11 ms a request.

Asked for again after the pause (`tests/browser-unit/preview-paused.spec.ts`): the locks refused in it, and the `open`
of a page's socket that the host missed.
No match in `docs/backlog`, `docs/process/traps.md` or the declined concepts (searched: debugger, pause,
breakpoint, lost messages). `ws-bridge-flow-control.md` is of the same frames, not of their loss.
