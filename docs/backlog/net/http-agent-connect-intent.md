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
can hang, and `net.connect(options, listener)`'s listener is not called there
(`tls.connect`'s is: `secureConnect`, ADR-0689).
A deferred call to base createConnection outside createSocket refuses.
Fetch resolves names and does not expose the address. A wrapper that calls
built-in `dns.lookup` synchronously for the same host is accepted. Its callback
result is ignored. A filter in that callback is not applied. Programs must
not rely on it here. A lookup that does not delegate synchronously (e.g.
cacheable-lookup returning a cached address) fails with `http.Agent.lookup`.
npm's own agent (`@npmcli/agent` `dns.js`) keeps addresses for 5 minutes: its second new connection to the registry
in one process is refused so, which npm tells as `FETCH_ERROR` (2026-12-29, `npx yarn@1` over a test's registry without
COI; the live registry works, its connection is kept).
A thrown error propagates.

## Resolver acceptance

Match live Node in `tools/node-parity-runner/cases/http/agent-lookup.test.ts`:

- Late failure after immediate abort with npm keep-alive reaches the request
  once, then close. No uncaught socket error.
- Inline failure through agent-base follows socket assignment, then close.
- Handoff with a keep-alive agent or standalone factory: writes before and
  after assignment complete once with `ERR_SOCKET_CLOSED_BEFORE_CONNECTION`
  after lookup failure or destroy. Clearing a timeout on connect keeps it off.
- Exercise all four owners across cancellation, timeout, address, failure
  and delayed delegation. Verify the chosen peer and address filtering.

## A `lookup` of the program's own, to a server of the project

Measured 2026-12-29 (`ba0157c528`, live Node v24.16.0): `localhost`, a `lookup` that answers `127.0.0.1` after 40 ms, a port
that is open and one that is closed.

| Request | Node | rifty |
|---|---|---|
| `http.request({ lookup })`, `agent: false` or the global one | `lookup` is asked, then 200 or `ECONNREFUSED` | `http.request.lookup` refused by name |
| `new http.Agent({ lookup })` | the same | `http.Agent.lookup` |
| `createConnection: (o) => net.connect(o)` with `lookup` | the same | `http.Agent.lookup` |

`net.connect({ lookup })` alone does as Node: `askLookup` (`socket-peer.ts`) asks, and the answer picks the address. The request could
take that way: first the `lookup` (`sought`), then who has the port. Users: got's `dnsCache`,
`cacheable-lookup`, guards against SSRF (`request-filtering-agent`, `ssrf-req-filter`); none of them was run. Outside the project
the browser resolves, so a filter there stays without effect. Trigger: after the refusal at once (ADR-0180 D2) is on `main`.

## A PAC list falls to `DIRECT`

`pac-proxy-agent` tries the proxies of a list in turn. With `PROXY p; DIRECT` rifty refuses
`http-proxy-agent` by name, the agent takes that for a proxy that failed, and the target gets the
request, `200`; Node sends it to `p` (its `connect` loop over real `http-proxy-agent` 7, loopback
target). Only a working proxy closes this: a refusal of any kind is the next entry's turn.

## Connection limits

Direct agents that carry their request options through connect can use fetch
(Chromium npm registry table). A spread or Object.assign preserves the
request symbol. Positional and rebuilt options lose it. They can reach
registered local HTTP servers. An external call without it opens a socket the
request goes into as bytes (ADR-0705). A request-bound change of port refuses (`http.Agent.port`). Custom lookup addresses, proxy connections and TLS peer facts
remain outside this HTTP transport.

## Question

How can connect listeners and callbacks match Node's ordering and error delivery
without sending before assignment or breaking delayed completion?
See agent matrix `connect-callback/*`, `connect-event/*`.
