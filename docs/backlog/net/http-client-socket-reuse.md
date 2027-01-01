---
area: net
status: draft
title: A keep-alive request over the host fetch never gets the freed, connected socket Node's agent hands on
created: 2026-12-09
why: Node's keep-alive agent gives the next request to the same origin the socket the last one freed — `reusedSocket` true, the request written at once, `writableFinished` true by the next tick; rifty's transport pools connections inside the host fetch, so every request gets a socket object that connects for a loop turn — `end(cb)` a tick after `'socket'` waits for `'finish'` where Node calls back `ERR_STREAM_ALREADY_FINISHED`, and got/axios read `reusedSocket` to retry a reset on a reused connection
sources: [docs/public/compat/http.md, tools/node-parity-runner/cases/http/client-teardown-matrix.declared.ts]
code: [packages/net/src/http/client-request.ts, packages/net/src/http/client-socket.ts]
---

## Context

PR #726 (`t3/http-client-response-shape`), matrix axis `socket-tick` (the action a tick after
`'socket'`) of `tools/node-parity-runner/cases/http/client-teardown-matrix`. Cells run in order on
Node's global agent; a cell right after a keep-alive cell takes that cell's freed socket. Cell
`egress/socket-tick/req.end(cb)/RS/close` (Node v24.16.0, 3 runs stable; rifty in the Node host):

```
node:  req:socket, ACT, act-end-cb ERR_STREAM_ALREADY_FINISHED:Cannot call end after a stream was finished, req:finish, …
rifty: req:socket, ACT, req:finish, act-end-cb, …
```

Node (`_http_outgoing.js` `writableFinished`): `finished && outputSize === 0 && socket.writableLength
=== 0` — a connected socket takes the write at once (probe: a fresh connection `connecting=true
writableLength=64 writableFinished=false`, a reused one `connecting=false writableLength=0
writableFinished=true`). rifty's `ClientSocket` is one per request and connects for a loop turn
(`client-request.ts` `#connect`), as Node's fresh socket. Declared cells: `*/socket-tick/req.end(cb)/*/keep-alive/body`
and `*/socket-tick/req.end(cb)/*/close` (`FRESH_SOCKET`); `reusedSocket` always `false` is the same
class (compat `http.md`, `ClientRequest` members).

### After an aborted `fetch` to the program's own server and one more, rifty's `server.close()` ends 4 s sooner than Node's

2027-01-01, Node v24.16.0, main `c0e637055e`, `93c2a836ff`. A program's `http.Server`; `fetch` of `/hang` (never
answered), 50 ms later `fetch` of `/whole` read out, the first aborted, one more `/whole` read out, then
`server.close(cb)`. Node: `cb` and exit 4 s later, 22 of 22 direct runs, 6 of 7 through the parity runner. rifty
(parity runner): `cb` at once, 7 of 7. Without the last `/whole` both close at once. Output is otherwise the same
(rifty's `exit at` line comes after the runner's capture: `process` there is the host's, `traps.md`
`parity-runner-in-process`).

Node's wait, traced (`trace.cjs`): after the abort undici opens one connection more than it uses. `close()` ends the
kept ones that had a request; this one never had any and stays for undici's `keepAliveTimeout` (4 s; set to 1.5 or
8 s, the close takes that). So not the freed socket of §Question: handing that on would not bring this wait.

Seen first as ~2 s of Node's loop after the end of the parity case `fetch/foreign-abort-signal.fault` (its rows
`aborted at the head`, then another). Programs: `reference/fetch-own-server-close-wait/`.

## Question

Can the freed `ClientSocket` be handed to the next request to the same origin (Node's
`agent.freeSockets`), connected, while the host fetch keeps the connection — or is reuse a declared
ceiling, the fetch pool being out of sight?

## Next

Owner net. Trigger: a client whose behaviour depends on reuse (`reusedSocket` retry in got/axios on
`ECONNRESET`). The `http.Agent` unit (ADR-0600) declares the same answer for agents: no pool,
`reusedSocket` `false`, `freeSockets` empty (parity `http/agent-matrix`). Sockets of the program's own are pooled (ADR-0705).
