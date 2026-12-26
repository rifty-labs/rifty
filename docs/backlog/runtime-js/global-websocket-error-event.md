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

Node v24.16.0, a port nothing listens on, `node -e "const s=new WebSocket('ws://127.0.0.1:1/'); s.onerror=(e)=>console.log('error', e.constructor.name, JSON.stringify(e.message)); s.onclose=(e)=>console.log('close', e.code, e.wasClean)"`:

```
error ErrorEvent ""
close 1006 false
```

rifty, the same socket, all four realms: `error Event` (the browser's: no `message`, no `error`), then
`close CloseEvent 1006 "" false`, as Node. The guest global is the browser's constructor (`installWebSocketKeepalive`).
`ErrorEvent` is not a Node global, so code reading `event.message` gets `undefined`.

Dedup: `global-websocket-text-bom` (messages), `net/global-websocket-loopback` (routing; its Next names events
against live Node only for loopback URLs): no error-event item.

## Next

Owner runtime-js; trigger: a client that logs or branches on `event.message`/`event.error`. RED first: the dead-port
socket as a parity case, the error event's class and own members.
