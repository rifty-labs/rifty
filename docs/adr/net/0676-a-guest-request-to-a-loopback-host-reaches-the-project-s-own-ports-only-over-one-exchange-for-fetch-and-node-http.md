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
3. **Sibling realms.** Replaces ADR-0180 D1–D3 (the preview frames; the
   first-acceptor rule stays). The request goes out on the port's own channel, everything after on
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
   rest carry meaning the caller would lose: they still reject (`cookie`, `origin`, `referer` no longer, since
   2026-12-29: ADR-0541). On a loopback request nothing is
   forbidden.
6. `https:` loopback goes outside, as `https.request` does: rifty serves no TLS (ADR-0181). Corrected by ADR-0739: it goes to
   the project's port too, by a TLS client that checks the certificate.

## Consequences

- A guest cannot reach a dev server on the user's machine by `localhost`; Node on that machine
  could. The guest's `localhost` is the project, as in a container; the host is reachable under
  another name (tests: `outside.localhost`).
- Silence refuses nothing: the table of ports (ADR-0671), in no-COI a Web Lock, tells who holds the
  port, so a server busy in synchronous code (a build) is waited for, as its backlog is in Node. The
  client asks for the holder every 500 ms until it has the answer's head, and the holder by a `probe` frame. One
  that let go is `read ECONNRESET`; the run that has the port but never heard the request (it opened
  its channel after) gets it again, as in ADR-0671; without the table that is a reset too. Nobody
  there: `ECONNREFUSED`, at once (ADR-0180 D2). Rejected: one waiting request for the lock instead of the
  questions. Node 24.16 never grants it when the thread that holds the lock is terminated.
- **No request runs twice for a lost frame.** A page loses the `BroadcastChannel` messages that come while a debugger
  pauses it; a Worker loses none. A realm numbers its first frames; the server keeps, for a client's realm, the number
  of the first one it heard: all behind it were heard. The number of a realm that is gone goes as the next client comes. To a `probe` it says `accept` again while it
  works, `answered` once the head is out, `unseen` only before that number. `answered` without a head is `socket
  hang up`. A `head` names its realm as an `accept` does, which may be the one lost. The preview's bridge then asks a `GET` or `HEAD` of a page once more, as a browser does where a connection
  it had ends without an answer; Node's client repeats nothing. Rejected: the ids of the requests that ran, for a
  time (a pause has no end), or until the client confirms (a frame more for each request).
  It does not cure a `chunk` or `end` lost behind the head, a server that closed as its answer without a body was
  lost, and a port that changes hands without a table: a page's bridge loses none of them where it may have a Worker (ADR-0740).
- no-COI: a request in the turn of `listen(port)` waits for this realm's open claim (ADR-0186); one
  from another realm finds the lock asked for in that turn (ADR-0180 D2).
- npm `undici` goes over a socket of its own (ADR-0689). undici's connection pool is not carried. A streamed upload
  connects once it has its first bytes: undici connects first, so its refusal does not wait.

## Mechanism sweep (`fault-classes.md` §Class-kill)

- Correlation: none added; the sibling route leaves the preview's request ids. The number of a first frame is that of
  `connectionName` (ADR-0707), counted per realm; the ended sockets of a port (`serveUpgrades`) are kept by id, as an
  `open` has no number.
- Lock: `navigator.locks` guards OPFS owners elsewhere; here it signals a realm's death and a bound
  port, guards no state.
- Backpressure: credit in bytes; the WebSocket bridge and the preview have none to share.

## Corrections

- 2027-01-01: §1 «Every spelling of loopback … names the project: one expression in io, `loopbackHost`»: the expression reads a host a URL has written out; a bare host (`net.connect`, `tls.connect`, `https.request` and `dns` by options) was taken as the program spelled it. The numbers `getaddrinfo` reads (`127.1`, `0x7f.1`, `0177.0.0.1`, `2130706433`, `0`), `localhost` in IDNA's spellings and, for `dns`, in capitals or with its dot were not the project: `net.connect` to them went to the page's `fetch` of `http://127.0.0.1:<port>`, `http://0.0.0.0:<port>` or `http://localhost:<port>`, the user's machine (Chromium, COI and no-COI: 40 requests of one program heard there), as did `127.0.0.1.` and `%6Cocalhost`, which Node finds nowhere. C07: a bare host is read as Node's `getaddrinfo` reads it (`inet_aton`, IDNA) before the expression, and one that is still no loopback but whose URL is reaches no page `fetch`: Node's `ENOTFOUND` (`socket-peer.ts` `nowhere`). `*.localhost` stays the user's machine.
- 2027-01-02: Consequences «until the client confirms (a frame more for each request)» rejected a confirmation frame for request deduplication; #2383 adds a client `received` frame on the exchange channel once the final answer frame (`end`, or a bodyless `head`) arrives — confirming receipt, not reading — so a closing server holds its loop exit behind client receipt, bounded by reset, peer death, the program's own end (#2388: its `exit()` waits for no ack), or a 2 s cap (`DELIVERY_TIMEOUT_MS`).
- 2027-01-02: §1 «`loopbackHost`, which the script of a preview page takes too»: the page's script took it for navigations alone; its `fetch`, XHR, subresources and Workers by a loopback address went to the user's machine, the service worker leaving every other origin to the browser (C72). The service worker takes it too: such a request to a port of the page's project is that port's server; others and `*.localhost` go where they went.
