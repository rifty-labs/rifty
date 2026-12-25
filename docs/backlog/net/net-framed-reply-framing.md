---
area: net
status: draft
title: A raw HTTP reply reaches its client only when its socket ends, chunk framing included
created: 2026-11-17
why: a guest `net.createServer` that writes a whole reply and leaves its socket open is never heard, and a chunked reply arrives with its framing in the body; Node's client reads both by the reply's head
sources: [docs/adr/net/0017-net-scope-and-streaming-rewrite.md, "PR #1027 review, 2026-12-23"]
code: [packages/net/src/net.ts]
---

## Context

`framedReply` takes what the program wrote until its socket ended, splits it at the first blank line and
hands the rest over as the body. `server.close()` waits for no such connection: nothing says whether one
left open still owes bytes. Bytes, latin1 headers and repeated headers arrive as in Node since PR #1027.
Raw replies on an `http.Server` connection are parsed (`reply.ts`, ADR-0637).

`pnpm exec tsx docs/backlog/net/reference/framed-reply.mjs`, Node v24.16.0, 2026-12-23:

| the server | Node | rifty |
|---|---|---|
| writes the reply and ends | the body | the body |
| writes it by its `Content-Length`, leaves the socket open | the body | no answer; as on main before |
| writes it, destroys the socket | the body | `ECONNRESET` |
| `Transfer-Encoding: chunked`, `3\r\nbad\r\n0\r\n\r\n` | `bad` | the framing too |
| status outside 200-599, or `100`/`103` before the reply | passes | `ECONNRESET` |

## Next

The parser an `http.Server` connection has (`reply.ts`), with this table as its rows. PR #1027 wrote a check "is the reply whole by its head" and
took it out again. It was wrong three times in review: it cut a body that held `0\r\n\r\n`, hung on a last
chunk in two writes, and took `foo:chunked` for `chunked`. Acceptance: compare with Node's client over
head × body × where the writes split, and event order (`'finish'` before `'end'`) on the socket.
