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

The host's page loses them too: a request of the preview gets `502 read ECONNRESET`. Eight frames of it load a page
of a `node:http` program over and over, without COI, while a debugger pauses the host's page 150 times for 15 ms:
46 answers of 338. By reading: the server's `accept` is lost, the page asks again (`requestSiblingRealm`), and the
server, which has answered, knows no such request (`unseen`).

Asked for again after the pause (`tests/browser-unit/preview-paused.spec.ts`): the locks refused in it, and the `open`
of a page's socket that the host missed.
No match in `docs/backlog`, `docs/process/traps.md` or the declined concepts (searched: debugger, pause,
breakpoint, lost messages). `ws-bridge-flow-control.md` is of the same frames, not of their loss.
