# ADR 0676: A guest request to a loopback host reaches the project's own ports only, over one exchange for fetch and node:http

Status: Accepted (a no-COI request to a port being taken: ADR-0731)
Date: 2026-12

> TL;DR: guest `fetch` to an `http:` loopback URL runs undici's own fetch algorithm over a rifty dispatcher that hands the request to `node:http`'s port route: this realm's registry, else a sibling realm over a per-exchange channel, else `ECONNREFUSED`. It never reaches the machine's own localhost. Headers the browser owns (`user-agent`, …) are dropped outside with one warning per name.

## Context

ADR-0541 sent every guest `fetch` through the browser: a program could not call its own server, and
`user-agent` — set by every SDK (openai, anthropic, ai, MCP) — rejected `fetch.requestHeaders`.
12 probed programs failed. `http.request` already had the route (ADR-0180), over the page preview's
frames: request bodies buffered, no backpressure (a slow reader cost memory without bound), headers
flattened to an object, a server process's death unseen.

## Decision

1. **One exchange.** `exchangeWithPort` (net) serves `http.request` and `fetch`: the registry, a
   sibling realm, `ECONNREFUSED`. Every spelling of loopback (`localhost`, `localhost.`, `127.0.0.0/8`,
   `0.0.0.0`, `::1`, `::`, mapped IPv4) names the project: one expression in io, `loopbackHost`, which the
   script of a preview page takes too. `*.localhost` does not: it is the one name by which a program
   reaches the user's machine, and Node's own answer to it depends on the machine's resolver. `fetch` gets it through io's seam
   (`registerHttpExchange`): runtime-js imports no net, and an entry without net names the
   capability (ADR-0622).
2. **undici's algorithm, not ours.** Generated beside the class graph (ADR-0541), over its
   modules, and loaded by the first loopback request: 10 KB gzip no boot pays. `dispatcher.ts`
   is the only rifty part: it plays undici's `Dispatcher`. Redirects, decoding, CORS mode, errors
   (`fetch failed`, `terminated` and their causes) and body rules are upstream's.
   npm `undici` is not on this route: its own `Agent` dials `net.connect` (ADR-0689).
3. **Sibling realms.** Replaces ADR-0180 D1–D3 (the preview frames; the probe window and
   first-acceptor rule stay). The request goes out on the port's own channel, everything after on
   the exchange's: no correlation ids in body frames. A sender is at most 2.5 MiB ahead of its
   reader's `pull`s, both directions: Node's kernel takes about that, and a process that gave a
   smaller answer ends without waiting for its reader (ADR-0644). Every bound port
   answers (`registerPort`), so a no-COI
   child's server is reachable too while its process lives.
4. **A dead realm.** A killed Worker says nothing; its Web Locks go (`realm-life.ts`, ADR-0644). The
   server waits for its client's lock, the client asks for its server's every 500 ms: `ECONNRESET`. A
   program dead of a signal whose realm stays for its children lets that lock go (`leaveRealm`).
   `process.exit()` parks the thread and its locks go 2 s later: a client says so itself, as a path
   socket does (`endSockets`, ADR-0660); in no-COI programs share a realm, and nothing parks. A server
   does not: an answer given just before goes out only as the thread is ended. What came before a
   connection was lost is read first, then its error, as from Node's kernel.
   Not both waiting: Node 24.16 spins a core while two threads each wait for a lock. The server
   hears its client until its connection closed, also after the answer: a head can go out alone. A
   heartbeat was rejected: a realm in synchronous code (`execSync`, a build) is alive and silent.
5. **Outside** stays the browser's `fetch` (ADR-0541 §4), one rule changed. `accept-charset`,
   `accept-encoding`, `connection`, `content-length`, `dnt`, `host`, `user-agent`: the browser sends its own
   or none and the server's answer is the same, so they are dropped and a process warning
   (`RIFTY_FETCH_HEADER`) says so once per name. `cookie`, `origin`, `referer`, `expect` and the
   rest carry meaning the caller would lose: they still reject. On a loopback request nothing is
   forbidden.
6. `https:` loopback goes outside, as `https.request` does: rifty serves no TLS (ADR-0181).

## Consequences

- A guest cannot reach a dev server on the user's machine by `localhost`; Node on that machine
  could. The guest's `localhost` is the project, as in a container; the host is reachable under
  another name (tests: `outside.localhost`).
- Silence refuses nothing: the table of ports (ADR-0671), in no-COI a Web Lock, tells who holds the
  port, so a server busy in synchronous code (a build) is waited for, as its backlog is in Node. The
  client asks for the holder every 500 ms until it is accepted, and the holder by a `probe` frame. One
  that let go is `read ECONNRESET`; the run that has the port but never heard the request (it opened
  its channel after) gets it again, as in ADR-0671; without the table that is a reset too. Nobody
  there: `ECONNREFUSED`, at once with the table, after 500 ms without. Rejected: one waiting request for the lock instead of the
  questions. Node 24.16 never grants it when the thread that holds the lock is terminated.
- no-COI: a request in the turn of `listen(port)` waits for this realm's open claim (ADR-0186); one
  from another realm inside that 100 ms window is refused, where Node has bound already.
- npm `undici` goes over a socket of its own (ADR-0689). undici's connection pool is not carried. A streamed upload
  connects once it has its first bytes: undici connects first, so its refusal does not wait.

## Mechanism sweep (`fault-classes.md` §Class-kill)

- Correlation: none added; the sibling route leaves the preview's request ids.
- Lock: `navigator.locks` guards OPFS owners elsewhere; here it signals a realm's death and a bound
  port, guards no state.
- Backpressure: credit in bytes; the WebSocket bridge and the preview have none to share.
