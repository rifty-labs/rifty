---
area: net
status: draft
title: "HTTP agents waiting for a connection event before assigning a socket can hang"
created: 2026-12-11
why: "fetch and the sibling broker have no connection notification before sending a request"
sources: [docs/adr/net/0600-http-agent-and-https-agent-run-as-in-node-the-transport-takes-the-connection-node-would-make.md, docs/public/compat/http.md, tools/node-parity-runner/cases/http/agent-matrix.declared.ts]
code: [packages/net/src/http/client.ts, packages/net/src/http/agent.ts, packages/net/src/http/agent-connect.ts]
---

## Context

The local HTTP registration can prove readiness. Fetch and the sibling broker
need assignment before dispatch. A socket assigned independently works, even
with a timing listener. An agent assigning only from `socket.once('connect', …)`
can hang. No TLS handshake is exposed to a `secureConnect` listener either.
A deferred call to base createConnection outside createSocket refuses.
Without a handshake npm’s connection timer does not start. Its idle timer
can fire before a slow DNS failure. A lookup that never answers needs an
abort or request timeout. The npm registry table covers both differences
and the fetch timeout on a stalled reply.

Direct agents that carry their request options through connect can use fetch
(Chromium npm registry table). A spread or Object.assign preserves the
request symbol. Positional and rebuilt options lose it. They can reach
registered local HTTP servers. External calls without it throw `net.connect`
or `tls.connect`. A request-bound change of port refuses (`http.Agent.port`).
Standalone sockets, custom lookup addresses, proxy connections, TLS peer facts
and raw bytes remain outside this HTTP transport.

## Question

How can connect listeners and callbacks match Node's ordering and error delivery
without sending before assignment or breaking delayed completion?
See agent matrix `connect-callback/*`, `connect-event/*`.
