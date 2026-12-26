---
area: runtime-js
status: draft
title: A program's global WebSocket fires a plain Event on error where Node fires an ErrorEvent
created: 2026-12-26
why: "a socket that fails to connect gives `onerror` an `Event` with no `message`/`error`; Node's undici gives an `ErrorEvent`"
sources: ["probe 2026-12-26 (epic no-coi-composable-sandbox, WebSocket and I5): Chromium 148, no-COI stock and frontend-build set, owner `runBin` and fork child"]
code: [packages/runtime-js/src/builtins/host-async-keepalive.ts]
---

## Context

Node v24.16.0, a port nothing listens on, `node -e "const s=new WebSocket('ws://127.0.0.1:1/'); s.onerror=(e)=>console.log('error', e.constructor.name, JSON.stringify(e.message), e.error?.constructor.name); s.onclose=(e)=>console.log('close', e.code, e.wasClean)"`:

```
error ErrorEvent "" TypeError
close 1006 false
```

(Port 1 is on fetch's bad-port list; a closed ephemeral port prints the same.)

rifty, the same socket, no-COI stock and frontend-build set, owner and fork child: `error Event`, then
`close CloseEvent 1006 "" false`, as Node. The guest global is the browser's constructor (`installWebSocketKeepalive`),
whose `error` is a plain `Event`: no `message`, no `error` accessor, so code reading `event.message` or `event.error`
gets `undefined` (Node: `''` and a `TypeError`).

Dedup: `global-websocket-text-bom` (messages), `net/global-websocket-loopback` (routing; its Next names events
against live Node only for loopback URLs): no error-event item.

## Next

Owner runtime-js; trigger: a client that logs or branches on `event.message`/`event.error`. RED first: a failed socket
to a non-local host (a loopback URL's route is `net/global-websocket-loopback`'s) as a parity case: the event's class
and its `message` and `error` reads.
