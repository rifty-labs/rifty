---
area: net
status: draft
title: "npm `undici`: a proxy, an upgrade other than WebSocket and HTTP/2 are refused"
created: 2026-12-25
why: "`ProxyAgent`, `connect()`, `upgrade()` to another protocol and `allowH2` need bytes no page can send"
sources: ["PR #1029, 2026-12-25", docs/adr/net/0689-a-net-socket-carries-http-1-1-and-reads-the-bytes-a-program-writes-as-requests.md]
code: [packages/net/src/http/wire.ts, packages/net/src/http/socket.ts]
---

## Context

`request`, `stream`, `fetch`, `Agent`, `MockAgent` of 6, 7 and 8 work over `net.connect`/`tls.connect` (ADR-0689).
Refused by name: `pipelining` above 1 (`net/http-pipelining-on-a-socket`), `net.Socket.write.CONNECT` (`ProxyAgent`, `connect()`), `net.Socket.write.upgrade` (`upgrade()` to
another protocol; its `WebSocket` runs, ADR-0709). undici 8's `Agent` in Node's own `fetch` fails in Node 24.16.0 too (`invalid onRequestStart method`).

jsdom 30 and later sends through undici: `fetch`, `XMLHttpRequest`, `JSDOM.fromURL` and a page's scripts equal Node on
servers of the project (`tests/browser-unit/jsdom.spec.ts`). Its `XMLHttpRequest` to a host outside ends with status 0
unless the host names `Access-Control-Allow-Origin` in `Access-Control-Expose-Headers`: the browser hides that header,
and jsdom checks it.

The other way, a dispatcher of rifty's in `Symbol.for('undici.globalDispatcher.1')` (branch `t3/undici-dispatcher`,
taken out of PR #1029), is given up: it served one package, never an `Agent` the program makes itself, and had to copy
the pool, `close()`/`destroy()`, `compose()` and the events of each major.

## Next

`connect()` and `upgrade()` to a server of the project: `http.Server` lets a client in with bytes, as `net.Server` does (`acceptBytes`, ADR-0707).
