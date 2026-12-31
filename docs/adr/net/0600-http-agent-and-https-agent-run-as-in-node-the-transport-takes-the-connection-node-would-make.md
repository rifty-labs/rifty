# ADR 0600: http.Agent and https.Agent run as in Node; the transport takes the connection Node would make

Status: Proposed
Date: 2026-12

> TL;DR: `http.Agent`/`https.Agent` are Node v24.16.0's (`_http_agent.js`, `https.js` transcribed). Every
> request goes through an agent object — the built-in `http.globalAgent`/`https.globalAgent` are real
> instances — resolved as `_http_client.js` does and run by ordinary dispatch down to the base
> `createConnection`. There, on the options Node would hand `net.connect`/`tls.connect`, read and
> validated as Node reads them, the request's own transport exchange is created (its scheme: the
> connection's, TLS or not) or refused by name. No pool. Supersedes the Agent clauses of ADR-0181 D2/D3 and
> ADR-0464 §4.

## Context

`new http.Agent()`/`new https.Agent()` threw (ADR-0464 §4, ADR-0181 D3); a request with an agent other than
`globalAgent`/`false` threw. Every npm HTTP client passing a plain keep-alive agent (got `agent:{http,https}`,
axios `httpAgent`/`httpsAgent`, node-fetch `agent`) failed. The agent's job is choosing and pooling
connections; rifty's transport (port registry, host `fetch`) owns connections and pools out of sight.
Two review rounds found requests leaving by another route than Node's (a structural pre-check; the
built-in global agent skipped by identity, a shared «unset» test, the URL's scheme): one path, Node's, is
the fix. Whole matrix vs Node: generated parity `http/agent-matrix` (declared cells in
`agent-matrix.declared.ts`) and the generated connect-option boundary matrix.

## Decision

1. **Object as Node.** Constructor (`proxyEnv` parsed as `internal/http.js` does — an invalid URL is
   `ERR_PROXY_INVALID_CONFIG` at construction), options validation, members, `getName`, `addRequest`,
   `createSocket`, `removeSocket`, `keepSocketAlive`, `reuseSocket`, `destroy`, the `'free'` handler,
   keylog listener: transcribed, each citing its Node line (`packages/net/src/http/agent.ts`,
   `https-agent.ts`, `http/proxy-config.ts`).
2. **One path** (`_http_client.js:215-256`, `http/client.ts`): `options.agent`, else `options._defaultAgent`
   (`node:https` passes its current `globalAgent`, `https.js:626`), else the current `http.globalAgent`
   (accessor, assignable); `false` → `new defaultAgent.constructor()`. The global agents are real
   instances (`{keepAlive: true, scheduling: 'lifo', timeout: 5000}`), mutated in place as in Node. The
   protocol check (`ERR_INVALID_PROTOCOL`), `defaultPort` and the port/host defaults are Node's.
   A standalone `options.createConnection` runs without an agent. Its callback or
   return value assigns once. Another port refuses before dispatch.
3. **The decision is where Node takes it.** The base `createSocket` calls `this.createConnection(options,
   oncreate)` by dispatch, with the request in a synchronous slot. The base `createConnection`
   (`http/agent.ts` `connectExchange`; https: `tls.connect`):
   - a `proxyEnv` that proxies this request (`checkShouldUseProxy`) → `http.Agent.proxyEnv`; otherwise
     direct, as Node;
   - the options are read in Node's order with Node's own «is set» predicate and validation per key
     (`http/connect-options.ts`, each entry citing its Node line): JS validation throws Node's error
     from there, synchronously; a set value the transport cannot apply → the exchange's connect error,
     `NotImplementedError('http.Agent.<key>')` (agent's option), `http.request.<key>` (request's),
     `node:https[.Agent].<key>` (TLS); a final host/port other than the request's target → `http.Agent.host`/
     `port` (another route is `net/http-agent-connect-intent`'s). Keys Node's connect does not read are
     ignored, as there; one it reads and rifty does not classify refuses (parity
     `http/connect-options-keys`);
   - the exchange's scheme is the connection's (`tls.connect` → `https:`), not the URL's; a TLS
     connection to a loopback host → `node:https.loopback` (the port registry serves plaintext).
   The base `createConnection` with no request (direct call, fake request) →
   `http.Agent.createConnection`/`https.Agent.createConnection`. An agent can also carry the request options to
   `net.connect` or `tls.connect` (below). Headers freeze the rewritten `req.path` (origin-form; an absolute form → `http.request.path`). A
   foreign or already used socket handed in via `req.onSocket` → `http.ClientRequest.onSocket`; an error handed in is the
   request's `'error'`, as `onSocketNT`.
4. **No pool.** A finished exchange leaves the agent's books (`agentRemove`): `freeSockets` stays empty,
   `reusedSocket` `false`, `keepSocketAlive`/`reuseSocket` never called; a queued request gets a fresh
   exchange. Claim one waiter before asynchronous creation. Node can reassign the replacement socket
   to another request. On creation error Node retains the failed request in `agent.requests`.
   Rifty removes it. Live waiters still wait for an actual release. Upgrades release on
   handoff or handshake failure. A queued request gets its socket in its own async scope, as
   `QueuedRequest` (`_http_agent.js:357`; ADR-0636).
5. **TLS session cache** (`_getSession`/`_cacheSession`/`_evictSession`) is not carried: only Node's TLS
   `createConnection` uses it (`https.js:352/421/427`).

## Guest ownership and connection callbacks

The loader binds stock HTTP and HTTPS namespaces and the resident server facade through the io
registry's host-only factory. Explicit overrides and replacement modules keep their identity.
Process-wide modules would share agent mutations across entries. Reading the current process at
request time would give a retained client the next guest's proxy. Constructors stay shared.
The loader binds the owning process at startup. A no-COI invocation follows replacements of
`process.env` until its existing scope ends, then retains the final object before host restore.
Standalone loaders sharing the REPL process keep their last observed env when replaced.
Like Node, the parsed proxy configuration is a symbol property inherited through agent wrappers.
An HTTP request exposes its absolute target and proxy headers before the connection refuses.
`NODE_USE_ENV_PROXY=1` is captured at loader creation. Any initial proxy loads HTTP then, otherwise
first import does. HTTPS reads its own proxy on module load. TLS reads the guest's
`NODE_TLS_REJECT_UNAUTHORIZED` default at connect, before spreading options. No guest trust-store
configuration or fetch proxy support. Native handles and OpenSSL payload checks stay named refusals.

A registered local port proves the HTTP connection. The base callback and socket listeners
share one `connect` event. Subclasses may translate socket errors before completing the request.
Fetch and the sibling broker require assignment before dispatch. There, a callback passed to
the base without assigning the socket gets `http.Agent.createConnection`. A socket assigned
immediately or later carries the request without notification. A wrapper assigning only from
`socket.once('connect', …)` can hang. An observer alongside an independent delayed assignment
looks identical before assignment (`net/http-agent-connect-intent`). A deferred call to the
base outside `createSocket` stays refused.

## Direct local HTTP

Agent-base 7 defers `connect` before calling the base `createSocket`. A synchronous
slot cannot identify its request. Matching by address mixes concurrent requests.
Options can also be copied or reused for another waiter. Leave the request undecided
until `ClientRequest.onSocket`, as Node does.

`net.connect(options)` and its alias read the original options, including inherited and
non-enumerable values.
A local HTTP server proves readiness. A preview bridge cannot. Bind the socket to that
registration through connect and dispatch. A rebind fails with `ECONNRESET`. No
broker or fetch fallback. IP literals skip lookup. A hostname with custom lookup
refuses. Before connect, `read()` finds no bytes. Raw writes and reads after
connect refuse by name. Before adoption a raw refusal closes the socket,
cancelling readiness and its idle timer. A queued refusal reaches its request.
Local sockets accept both TCP setter values. The same-realm handler has no TCP
connection to tune. Fetch keeps its existing constraints. The non-writable
`net.Socket` used to reserve an agent slot connects nowhere.

The request accepts its base exchange or adopts an unused direct socket once.
The same check runs before agent accounting. The request supplies method, headers
and body. The socket selects the server. An upgrade would leave this registration
for bridge discovery, so it fails with `http.ClientRequest.upgrade` before any
channel opens. An unreturned socket stays with its creator.
A socket handed over with an error is destroyed by `onSocketNT`. If its current
request heard the error, `_hadError` suppresses a second delivery.
A delegator's error without a socket after assignment gives error and close, then response
and close. Before assignment the connection returns unused (matrix `direct/handoff`).

A synchronous local connection refusal after dequeue reaches the waiting request.
Recheck both limits before handing on the slot. An error listener may have taken it.
Guest throws propagate. A replacement callback error leaves live waiters queued
until another release, as in Node.

## Agent-owned fetch

A symbol on the options preserves the target across spreads and promise jobs.
Positional or freshly built options have no external target. A local HTTP
registration can still accept them. npm can pass failed options to a new waiter.
Validate at connect, then assign the unused socket once at `onSocket` after
checking scheme, host and port. Fetch resolves names. Invoke a lookup once.
It must call the built-in resolver synchronously for that name, as npm does.
Ignore callback results. Propagate a thrown error. Otherwise refuse a custom
resolver with `http.Agent.lookup` before creating a socket.
The HTTPS frame covers agent resolution and socket creation (agent-base).
No handshake event or TLS peer facts. No raw writes.

A host may bind one public origin to its registry base. npm’s custom headers
need a preflight the public registry rejects. Preserve them on a same-origin
route. Never send credentials there or follow a redirect. Allow reads and audit POSTs only.
Buffer audit uploads for Chromium HTTP/1.1. Carry the mapping with worker startup outside guest env.
The library has no default. See the Chromium npm registry table on both hosts.

## Standalone registry clients

Undici 7.26 writes HTTP/1.1 itself. Only a standalone connection to the exact
host-mapped registry may do this. Attach neither an agent exchange nor a local
port. Request intent still selects the agent path, including npm. A standalone
registry socket cannot be assigned to a ClientRequest.

Read one request at a time. Require origin form and the connected authority.
The target comes from the connection, never from Host. Delegate to the same
mapped fetch and response decoding policy. Bound framing to 16 KiB and audit
uploads to 16 MiB. Chromium HTTP/1.1 needs a complete upload. Reject pipelining,
ambiguous framing, tunnels, upgrades and HTTP/2. Resume response reads on
Duplex demand. EOF before a frame completes leaves the truncation to the client
parser. The socket owns the loop reference even between requests.

The connect events advertise a writable virtual transport. Fetch owns the
network and starts on dispatch. No TLS peer facts or physical connection identity.
A relay would add an outbound network authority. The registry route needs none.
See the two npm-registry browser suites and the registry socket fault tests.

## Consequences

- Plain agents in got/axios/node-fetch work over real tarballs (acceptance `http/agent-clients`); real TLS
  requests through `https.Agent`/`https.globalAgent` complete against an offline CA.
- A subclass's `addRequest`/`createSocket`/`createConnection` runs — on the global agent too; one that keeps
  the request's target and calls the base rides the transport.
- `http.request('https://…')` is `ERR_INVALID_PROTOCOL`, as in Node: hosts use `node:https` for https
  (rifty's git plugin does).
- The base connection validates synchronously and reports refusals as the request's `'error'`.
  Direct `net.connect` refusals throw. An async agent can relay them as request errors.
- npm 11.21.3's direct HTTP agent reaches an IP-literal local registry. Proxy sockets and raw connections remain outside this route (`net/http-agent-connect-intent`).

## Decisions

- 2026-12-27 — ADR-0705: a foreign socket handed in (§3's `http.ClientRequest.onSocket`) carries the request as bytes; the
  refusal stays for a second socket and for one another request used. The base `createConnection` with no request opens a
  `net.Socket`/`tls` socket (ADR-0689) and refuses only a proxy and what that socket refuses.
- 2026-12-27 — §4: sockets of the program's own are pooled as Node pools them (`freeSockets`, `reusedSocket`, `keepSocketAlive`,
  `reuseSocket`, `maxFreeSockets`, `scheduling`). Exchanges still are not: there is no connection to keep.
- 2026-12-28 — §Agent-owned fetch, “No handshake event”: a request's TLS socket emits `'secureConnect'` once the page may ask (ADR-0689).
- 2026-12-27 — ADR-0709: a WebSocket upgrade over a direct `net.connect` goes to the server it connected to, as bytes
  (`http.ClientRequest.upgrade` before). A request asks a `connect` the program put on `net.Socket.prototype` first.
