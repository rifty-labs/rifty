---
area: net
status: draft
title: A client whose upgrade is refused does not see the HTTP reply
created: 2026-12-23
why: "a server that answers an upgrade with `401` or `404` is a common WebSocket auth check; the rifty client gets an error `invalid websocket upgrade response`, Node's gets `'response'` with the status and body (`ws`: `Unexpected server response: 401`)"
user_story: As a developer of a WebSocket server with an auth check, I want a refused client to see my 401, but today it only sees the connection fail
sources: ["PR #1027 review, 2026-12-23: parity runner and Chromium against Node v24.16.0"]
code: [packages/net/src/http/upgrade-socket.ts, packages/net/src/http/server.ts, packages/net/src/http/client-upgrade.ts]
---

## Context

```js
server.on('upgrade', (req, socket) => {
  const res = new http.ServerResponse(req);
  res.assignSocket(socket);
  res.writeHead(403, { 'Content-Length': 2, Connection: 'close' }).end('no');
});
```

`http.get` with WebSocket upgrade headers in the same process: Node `response 403 no`; rifty
an error without a code. `socket.end('HTTP/1.1 403 …')` the same. The bridge's `close` frame carries a code
and a reason only (ADR-0189), and `assignSocket` hands the socket the head alone. A page's
`WebSocket` sees no status in a browser either; only the `node:http` client loses something.

A server with no `'upgrade'` listener is the same gap: Node runs its `'request'` handler and the
client gets that response (`426`, a page); rifty's bridge answers nothing, so the client reports
`ECONNREFUSED` after 1 s.
