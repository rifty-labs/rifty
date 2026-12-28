# ADR 0736: A program's request to a server of the project crosses as plain data

Status: Accepted
Date: 2026-12

> TL;DR: between a client and a server of the project go the method, the target, header pairs, the body and the status as the program wrote them, not a fetch `Request` and `Response`. `fetch` and the preview keep theirs. To the outside, what the browser would send to another address or cannot send is refused by name.

## Context

The exchange (ADR-0154) handed a server a fetch `Request` and its client a `Response`. No browser stands between two
programs, yet fetch's classes changed what they said: `/a/../b` arrived as `/b`, headers sorted in lower case,
TRACE and a body on GET were refused, a `205` lost its body, `1xx` had nowhere to go, so `Expect` hung.

## Decision

1. **`PortRequest` / `PortAnswer`** (`port-exchange.ts`): plain fields that a `Request` and a `Response` have too. A
   `target` marks a head a program wrote: it is taken as is and judged as llhttp and `_http_server.js` do. Without it
   (`fetch`, preview, public `dispatchToPort`) nothing changes.
2. **The same channel and the same accounts.** The open frame has one more field; a `1xx` is one more `head` frame.
3. **Outside** a `#`, a `\` in the path and a target not in origin-form are `http.request.path`: the server would see
   another address. Dots the browser resolves go out resolved, as before: a server answers both alike (RFC 3986
   §6.2.2.3), and a refusal would fail working programs. `Expect` is refused after 10 s without a `100`, and only if the program waits
   for it: the AWS SDK goes on by itself after 6 s.
4. **Rare heads are judged by a file of their own.** The start bundle asks one question of a request, `isRareHead`: an
   ordinary method, an origin-form target, a `Host`, at most one plain length or `chunked`, no `Expect`. What fails it, a raw
   `net.Server`'s answer and the refusals to the outside go to `http/strict.ts`, an `import()` as `wire.ts` is: the
   exchange is asynchronous, so nothing needs a synchronous read. 1.5 KB gzipped at start instead of 2.4.

Rejected: Node's client and server over a byte pipe (`net/http-bytes-between-programs`): a new connection each costs
more than the exchange, and it did not run without COI.

## Consequences

- CONNECT, trailers and pipelining still refuse by name: they need bytes.
- An unframed body, a wrong `Content-Length`, no `Host`, an unknown method: `400`, as Node's parser answers. rifty used to serve them.
- Outside, resolved dots and added percent-encoding are silent (compat `http.md`).
