# ADR 0702: A preview page lives on localhost, at its program's port

Status: Accepted
Date: 2026-12-27

> Correction (2026-12-27): HTTP says so too. The Service Worker tells the page whose a request is (port of
> the client that asks), its referrer, policy, mode and destination; the page composes `Origin`, `Referer`
> and `Sec-Fetch-*` as Chromium does for two ports of localhost. Whose a navigation is, the browser's
> `referrer` alone says: its prefix, or a page of the program that is at that address now (asked, 500 ms
> at most). Not `clientId`, the page it replaces in Chromium; not what pages remember of clicks and forms
> (ADR-0690 routes by it): two reviews found another's navigation taken for the program's, as an unused
> memory fits any that comes after. Another site cannot say our address. The host can, from that address:
> its form passes, it owns the origin, and an app's form on `/` in a host at `/` has to; a link or a frame
> from there does not. Back through another site a navigation keeps our origin as its `referrer`: a form
> is told by its `Origin: null`, a link is not, so one that names no more than `/` is nobody's. Author
> unknown: no address of ours is named; a link or a frame says `Sec-Fetch-Site: none`, a form
> `cross-site`. A server that lets `none` in lets such a navigation in too, a form not. What stays
> different: compat "Whose request a server of the preview is told".

> TL;DR: whatever site shows it, a page of the program on port P is a page of `http://localhost:P`. Its
> sockets say so: `Host`, `Origin` and the port they reach. HTTP says so in `Host` alone yet; `Origin`,
> `Referer` and `Sec-Fetch-*` came with the next change (Correction). Replaces
> ADR-0354 §1 and ADR-0355 §4, refines ADR-0189 §2.

## Context

HTTP told the program `Host: localhost:<port>` (ADR-0189) and the page saw its localhost address
(ADR-0690), but a socket carried the site's `Host` and `Origin`. Next 16 refuses such a page: a click
does nothing, an edit is not shown. webpack-dev-server refuses it too, so the starter named the site in
`allowedHosts`, and every user's own project had to.

ADR-0189 sent every loopback socket to the page's own port, whatever port it named: a page asking
another server of the project spoke to its own, without a word.

Measured, Chromium 148 beside Node 24.16.0, a page on `localhost:A`:

| the page opens | `Host` | `Origin` |
|---|---|---|
| its own address | `localhost:A` | `http://localhost:A` |
| `ws://localhost:B` | `localhost:B` | `http://localhost:A` |
| `ws://127.0.0.1:A` | `127.0.0.1:A` | `http://localhost:A` |
| any, from a `blob:` Worker | as its page | as its page |
| any, from a sandboxed frame | as above | `null` |
| `ws://localhost:<nobody>`, `wss://` to a server without TLS | — | `error`, then 1006; no server is asked |

## Decision

1. **`Origin`** of a preview page's socket is `http://localhost:<port of the page>` (port 80 unnamed, as
   a browser writes it), never of the port it asks. A frame the page makes of text (`srcdoc`, `blob:`) is
   the page's: it has the site's origin. One without an origin (`sandbox` without `allow-same-origin`,
   and its Workers) says `null` in Node. Here it connects to nothing: Chromium gives it no locks, no
   channel to the site's pages and no Service Worker (measured, frame and Worker). Refused, by name in
   the console. A client of the program (`ws`, `http.request`) sends what it is given
   (ADR-0354 §2).
2. **Which server.** The site's own host (`location.host`) is the page's port. A loopback name, or the
   site's name, with another port is that port's server. Others go to the network.
   The same text can mean both, `ws://localhost:5173` on a site at `localhost:5173`: it is the page's
   own address. That is no corner: rifty's own development and any host's run there, and a program
   that copies `location.host` must reach itself.
3. **`Host`** is that address on localhost: the site's name becomes `localhost`, another loopback name
   stays as written.
4. **`wss:`.** The program's servers speak no TLS (`https.createServer` throws). On an `https:` site a
   program copies the scheme from its page, for its own address and for another port: both are taken as
   `ws:`, also where the program wrote `wss:` itself, which Node refuses. On an `http:` site it can only be
   the program's own word: refused as Node's server refuses the handshake.
5. The starters carry no `allowedHosts`.

## Why the earlier refusal falls

ADR-0354 and ADR-0355 kept the site's Origin, as a rewrite would lie about provenance. The check of a
dev server guards a real port of the machine from pages of other sites. No other site reaches ours: the
channel and the Service Worker are the site's own origin's (`tests/browser-unit/preview-sockets.spec.ts`,
"a page of another site"). A site that frames a preview page gets the program's page with its own
Origin, in Node too; Chromium's storage partitioning cuts even that off.

Pages of one site are not guarded from each other: a page of port A can write a frame that says port B.
It shares the origin with B's page already, its storage and its `BroadcastChannel`; a check here would
guard nothing.

## Consequences

- webpack-dev-server and Vite update their page on a deployed name with no setting (`tests/e2e-hosted`;
  Vite did before too, by its token).
- A server that compares `Origin` with its own `http://localhost:<port>` or with `Host` accepts its page
  and refuses another port's, as in Node.
- A program that has the site's name in an allow-list no longer needs it. One that compares `Origin` with
  what its page reads in `location.origin` differs: that is the site's (compat "WebSocket of a page in
  the preview").
- A port nobody listens on is told after a second, as any socket without a server (Node: at once).

## Corrections

- 2027-01-02: §2 «Which server» held for sockets alone; a page's HTTP by a loopback address (`fetch`, subresources, Workers) reached the user's machine (C72). It is that port's server too, `Host` as written; an address is another site to `localhost` (`Sec-Fetch-Site: cross-site`), one no browser trusts (`0.0.0.0`, `[::]`, mapped) is told no `Sec-Fetch-*`, as Chromium does. No CORS between ports: compat "Whose request a server of the preview is told".
