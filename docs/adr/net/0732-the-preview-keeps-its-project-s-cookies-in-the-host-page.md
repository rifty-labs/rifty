# ADR 0732: The preview keeps its project's cookies in the host page

Status: Accepted
Date: 2026-12-28

> TL;DR: the host page has one cookie store per project, with Chromium's rules for `http://localhost`. The
> page's bridge adds `Cookie` to a request and takes `Set-Cookie` from its answer; the host passes a page's
> WebSocket on to the server with its cookies. In memory: a reload of the host logs everybody out
> (`service-worker/preview-cookies-in-scripts`).

## Context

No login of a program held in the preview: a browser gives a service worker no `Cookie`, and drops
`Set-Cookie` of a `Response` a page or a service worker makes. Next to Node 24.16 with Chromium:
express-session, passport, Koa's signed cookies, next-auth, Auth.js and socket.io with a session all said
"nobody".

## Decision

1. **Where.** `PreviewCookies` in the page that bridges the ports. Not the service worker: the browser
   stops it when idle. Not the browser's own store: it is the host's, `HttpOnly` cannot be written there,
   and every project of the origin would share it.
2. **Whose.** One store for all ports of a project, as `localhost` has; it outlives a restart of the
   server. Another project has its own: on localhost all programs of a machine share one, here two
   projects are two computers.
3. **Rules** are Chromium's by RFC 6265bis: `tests/browser-unit/preview-cookie-rules.spec.ts` gives the
   same lines to it and to the store.
4. **Which request.** By its `credentials` alone, as Fetch has it: `include` (navigations, images,
   sockets), or `same-origin` to the page's own port, unless another port led it there; both ways, `Cookie`
   and `Set-Cookie`. The host page
   is another origin to the program. `SameSite` holds back only where the browser names a page of another
   site: one that names nobody may be the program's own (`no-referrer`, Helmet's default).
5. **WebSocket.** A page's `open` reaches its server and the host's page at one time. The server leaves
   it, the host sends it again with `Cookie`, marked `passed`; so do its `probe` and its last `close`,
   which else could come before the `open` they are about. The server keeps nothing for a socket that
   waits, and takes the first `open` it is passed: a port can have two hosts (two sandboxes, two tabs).
   The page waits for its host, as it does for a busy server, and is never let in without its cookies. A
   host mounts a port moments after its `listen`: it calls the channel (`host`), and a page that asked
   before asks again. So it answers the `probe` of a socket it does not know: a debugger's pause loses messages.
6. `HttpOnly` keeps a cookie from `document.cookie`, no more: every script of the origin can ask the
   server, and hears the channels. The origin is the boundary (trust model).
7. Names and values are in no error, no `console`, no diagnostics.

## Rejected

- The server asks the host for the cookies of each `open`: a wait, its end and its timeout in every
  server, for the same hops.
- The page's script adds them: `HttpOnly` ones would lie in the page, and its size is at its limit.
- One host per port by an exclusive lock, so the server need not know ended sockets: in Chromium a socket
  opened as the bridge is mounted again reached no host (18 of 25 mounts), and a busy tab held up another's.
- A page without a host is refused, told by a Web Lock: a socket opened right after its server's `listen`
  lost to the mount (12 of 12 in COI, 10 of 12 without). Every port of a project gets its host.

## Consequences

- `sw.js` +112 B gzip, `node:http` +114 B gzip, the page's start +216 B; the store and the sockets'
  part (2.6 KB gzip) come with the first bridge.
- Two no-COI tabs that serve one port share it (`net/ports-shared-by-tabs`): a server can be sent the
  other tab's cookies, as it is its requests.
- DevTools shows none of these cookies.
