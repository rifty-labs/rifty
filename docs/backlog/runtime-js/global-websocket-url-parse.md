---
area: runtime-js
status: draft
title: A program's global WebSocket constructs a socket for a non-URL with its Worker's URL as the base; Node throws SyntaxError
created: 2026-12-26
why: "`new WebSocket('not a url')` constructs a socket to the page's own origin under the Worker script's path, where Node throws at the call"
sources: ["probe 2026-12-26 (epic no-coi-composable-sandbox, WebSocket and I5): Chromium 148, no-COI stock and frontend-build set, owner `runBin` and fork child"]
code: [packages/runtime-js/src/builtins/host-async-keepalive.ts]
---

## Context

The guest global is the browser's constructor (`installWebSocketKeepalive`), whose URL parser takes a relative URL
against the Worker's base and turns `http(s)` into `ws(s)`. Node 24's undici takes no base.

Node v24.16.0, `node -e "for (const u of ['not a url','ws://127.0.0.1:1/#frag','ftp://127.0.0.1/']) { try { new WebSocket(u) } catch (e) { console.log(JSON.stringify(u), e.constructor.name, e.name, JSON.stringify(e.message)) } }"`:

```
"not a url" DOMException SyntaxError "TypeError: Invalid URL"
"ws://127.0.0.1:1/#frag" DOMException SyntaxError "hash"
"ftp://127.0.0.1/" DOMException SyntaxError "expected a ws: or wss: url"
```

rifty, the same calls, all four realms alike:

- `'not a url'`: no throw; `url` `ws://127.0.0.1:5411/@fs/<repo>/packages/workbench/src/workers/not%20a%20url`
  (stock; the set: its fixture's directory) — a socket aimed at the dev server (the probe closed it at once: whether
  the upgrade reaches it is not recorded), and the Worker script's path in the program's hands.
- `#frag`, `ftp:`: `DOMException` `SyntaxError` too, Chromium's messages ("Failed to construct 'WebSocket': The URL
  contains a fragment identifier ('frag'). …", "… The URL's scheme must be either 'http', 'https', 'ws', or 'wss'.
  'ftp' is not allowed.").
- `http://127.0.0.1:1/` → `ws://127.0.0.1:1/` in both.

A URL with a loopback host is undici's to parse since `node-websocket.js` (ADR-0640): these are left to the browser's class.

Dedup: `global-websocket-text-bom`: no URL-parse item.

## Next

Owner runtime-js; trigger: a program that passes a relative or malformed URL. RED first: the three calls as a parity
case, Node's class, name and message.
