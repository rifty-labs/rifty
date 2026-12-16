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

Direct agents that carry their request options through connect can use fetch
(Chromium npm registry table). Rebuilding options from scratch loses the request.
The no-agent factory runs, but a different port refuses (`http.Agent.port`).
Standalone sockets, custom lookup addresses, proxy connections, TLS peer facts
and raw bytes remain outside this HTTP transport.

## Question

How can connect listeners and callbacks match Node's ordering and error delivery
without sending before assignment or breaking delayed completion?
See agent matrix `connect-callback/*`, `connect-event/*`.
