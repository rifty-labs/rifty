---
area: net
status: draft
title: A request body its head does not tell of, or whole before `end()`, ends otherwise than in Node
created: 2026-12-28
why: a handler of a body longer than its Content-Length hears `aborted`, Node `end`; an agent's next request waits for an `end()` that Node does not need once the length is reached
sources: [docs/public/compat/http.md, tools/node-parity-runner/cases/http/client-refused-early.case.ts]
code: [packages/net/src/http/request.ts, packages/net/src/http/server-socket.ts, packages/net/src/http/client-request.ts]
---

## Context

Live Node v24.16.0 against rifty, the same in one process and between two. "Drains": the handler is
`req.resume().on('end', () => res.end('ok'))`. "Queued": `Agent({ keepAlive: true, maxSockets: 1 })`, a GET asked for on the
response's `'end'`. Client `http.request`, `CL`: `Content-Length`.

| request | server | Node | rifty |
|---|---|---|---|
| POST or GET, CL 0, `end('body')` | drains | 400 | 200 |
| CL 2, `end('body')` | drains, `clientError` | `req` ends with `bo`, `complete` true | `aborted`, `complete` false |
| GET, no CL, `end('body')` | drains | 400, `req` ends empty | 400, `aborted` |
| CL 2, `end('body')`, `agent: false` | answers at once | 200, `clientError` `HPE_CLOSED_CONNECTION` | 200, no `clientError` |
| CL 4, `write('body')`, no `end()`, queued | drains, `keepAliveTimeout: 0`, 40 ms later `close()` | request closes, GET `ECONNREFUSED` | GET waits |
| the same | `closeIdleConnections()` instead | request closes, GET 200 | GET waits |
| the same | `closeAllConnections()` or `req.socket.destroy()` instead | request closes, GET 200 | both wait for `end()` |
| the same | `keepAliveTimeout: 90`, nothing closed | GET 200 past it | GET waits |
| GET or DELETE, CL 0, `flushHeaders()` alone, queued | the same | GET 200 | GET waits |

- GET, no CL, `agent: false`, `write('')`, `end()` in `'response'`: Node 200, rifty `ECONNRESET`.
- `ClientRequest.useChunkedEncodingByDefault` changes nothing (`net/http-client-members`); in Node it decides the framing.
- `clientError`'s message for `Transfer-Encoding: chunked, gzip`: Node ``Invalid `Transfer-Encoding` header value``, rifty ``Request has invalid `Transfer-Encoding` ``.
- `write('', a)`, then in `'response'` `write('', b); end('', cb)` with CL 0: Node `'finish'`, `cb`, `b`, rifty `b` first.
- Line ends alone behind a body: Node passes them over, rifty answers 400.
- CL 10 MB, `end(body, cb)` by a keep-alive agent, the server answers 413 without reading and its connection ends. rifty in every row:
  `finish`, `cb`, 413, `close`, the agent's next request 200; the unsent rest is no error. Node (6 runs; the next request is 200 too):
  - `Connection: close` in the answer: 413, `finish`, `cb`, `'error'` `EPIPE`, `close`; between two processes at times no 413 at all;
  - `req.socket.destroy()` on the answer's `'finish'`: 413, `finish`, `cb`, `close`, then `write ECONNRESET` on the freed socket, which has
    no listener: an uncaught exception; between two processes at times on the request, before the answer or behind it;
  - the same 40 ms later: 413, `finish`, `cb`, `close`.
  With 100 kB all rows are as Node, but a GET that waited for the only socket (`maxSockets: 1`, destroyed on `'finish'`): Node gives it that
  socket, `ECONNRESET`; rifty one of its own (`net/http-client-socket-reuse`), 200.
- `pipeline(upload, http.request(…))`, no CL, the server answers 413 and its handler reads nothing. What the callback gets, Node 4
  runs, rifty 6 (COI and no-COI, no run differs; `reference/pipeline-early-413/`). "Kept": a keep-alive agent and no
  `Connection: close` in the answer; "not kept": the other three.

  | server | connection | body | Node | rifty |
  |---|---|---|---|---|
  | same process | not kept | 1 MB | success | `ERR_STREAM_PREMATURE_CLOSE` |
  | same process | not kept | 16 MB | `EPIPE` | `ERR_STREAM_PREMATURE_CLOSE` |
  | same process | kept | 1 MB | success | success |
  | same process | kept | 16 MB | no call in the 4 s watched | success, behind `finish` |
  | a child's | any | 1 MB | success | success |
  | a child's | not kept | 16 MB | `EPIPE`, no 413 | `ERR_STREAM_PREMATURE_CLOSE`, 413 |
  | a child's | kept | 16 MB | no call in the 4 s (2 runs), success (2) | success, behind `finish` |

A rework of all of it is on branch `t3/http-request-leftovers`, `0357c6f0007b14a83a0c40e6e29ad6005a1ac6fd`, with the parity cases
`http/request-body-framing` and `http/request-implicit-length`. Not merged: three reviews in a row found regressions in it. Two are
left: GET without CL, on `'socket'` `write('\r\n'); end('body')`, is a 200 there (Node 400, without the branch 400); and the rows of `close()` and
`closeIdleConnections()` above, a connection that waits for its client's `end()` not being an idle one.

Dedup: `net/http-objects-stream-lifecycle` (terminal events of an ordinary body), `net/http-client-write-after-early-response` (what
`write()` returns); neither has these.

## Question

Which mechanism gives both: the message complete at its length and the connection idle from then on, while the client's body stream is
still open; and the bytes behind the length judged before the answer goes out, however they were split?

## Next

Owner net. Trigger: a program or package that meets one of the rows; none is known (2026-12-28).
