# ADR 0704: A request out of the page goes without the headers a browser takes and says which

Status: Accepted
Date: 2026-12

> TL;DR: `http.request`, `https.request` and a `net.Socket` send a request outside whatever headers the program set; each one the browser takes away is named once on stderr. Refused: only what makes it another message.

## Context

Over the page's `fetch` the browser drops or replaces some twenty request headers without an error, `cookie` among them.
`http.request` said nothing: a login was lost in silence. `fetch` (ADR-0541 §4, the user's choice) rejected instead. For
`http.request` that would break what works: Vite `server.proxy` and http-proxy-middleware pass on all a page sent
(`cookie`, `origin`, `referer`, a `Host` of the dev server), and jsdom, the AWS SDK, axios set some themselves.

## Decision

1. **Told of**, once per name and program, `RIFTY_FETCH_HEADER`: every header lost whose loss a server can answer to. The
   text says what the browser sends instead, for `cookie` and `expect` also what follows from it.
2. **A `Host` other than the address** too, with both: a virtual host cannot be chosen by a header. A refusal broke Vite
   `{ target }`, whose `Host` is the dev server's. Corrects ADR-0689 §4.
3. **Silent**: headers every client sets and no answer depends on (`connection`, `accept-encoding`, `user-agent`, …), and `sec-*`
   but `sec-fetch-site`, by which a server refuses another site's POST. An empty value.
4. **Refused** (`http.request.headers`): `trailer`, `upgrade` on an ordinary request, a `transfer-encoding` other than
   `chunked`; a wrong `content-length` (`http.request.content-length`): the server would read another message. A
   `net.Socket` has its own names (`net.Socket.write.<feature>`).
5. **A WebSocket upgrade** goes over the host's `WebSocket`, which takes subprotocols alone: every other header is
   told of, `authorization` too, but those of 3.
6. Once per name whoever sent it first: after `http.request` told of `cookie`, a `net.Socket` of the same program does
   not. `fetch` counts apart. A program is known by its fds: in no-COI all commands of a project share one process
   object, and a program may replace `process.stderr`. A worker thread has its own.

7. **No cookies of the page's user**, `credentials: 'omit'`: by default `fetch` adds them on the page's own origin and
   keeps a `Set-Cookie`. A program is not that user, and Node has no cookies of its own.

## Consequences

- A `WebSocket` sends them still, to the page's origin, its other ports and the rest of its domain: the browser has no
  switch. A site with a login opens rifty on a separate site and checks the `Origin` of a handshake.
- npm, pnpm, axios print nothing: all set `user-agent`, and a line in each install is not Node's stderr.
- `git` goes the same way: a proxy on the page's origin gets no cookie of the user, and a 401 from there no longer opens
  the browser's login window.
- `'continue'` never comes and is not invented: the head goes out at once, as Node's, the AWS SDK waits its 6 s before a
  large upload, and a client that waits without a limit has read on stderr why.
- On a `net.Socket` `Expect` stays refused (`net.Socket.write.expect`): its programs read the `100` as bytes.
- `fetch` drops `cookie`, `origin`, `referer`, `sec-fetch-site` with one warning a site (since 2026-12-29, ADR-0541; it rejected them, and
  h3's `proxyRequest` answered 502).
