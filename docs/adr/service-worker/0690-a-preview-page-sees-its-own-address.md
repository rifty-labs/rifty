# ADR 0690: A preview page sees its own address

Status: Accepted
Date: 2026-12-27

> TL;DR: a program's page in a preview frame takes `/preview/<port>` off its own URL before any of its
> scripts; the SW then finds the port by the client's creation URL, and for a navigation without a
> client by asking the pages which of them started it. Refines ADR-0097, ADR-0160, ADR-0189.

## Context

A page was opened at `/preview/5173/about` and read that in `location.pathname`. React Router, Vue
Router and TanStack Router showed their 404, `usePathname()` of Next carried the prefix, Vite did not
reload a nested HTML file (its client compares paths). `location` cannot be replaced by a script, and
package bytes are not edited.

ADR-0097 finds the port by the client id, else by a prefixed referrer, and forbids `clients.get()` for
an unknown request. Without the prefix the referrer says nothing; after a SW restart nothing is known.

Measured, Chromium 148 (COI and not) and Firefox 150:

- `WindowClient.url` is the URL the document was created with; `replaceState` does not change it.
- A navigation's `clientId` is the document being replaced (reload, link, form, back). It is empty for
  a new context: a nested frame, `_blank`, `window.open`. In Firefox it is always empty.
- A redirect on reload or back drops the entry's `history.state`, its Navigation API state and key, and
  the document two `pushState` entries share. In both browsers.
- A page rewritten naively loses nested frames, new windows and everything after a SW restart.

## Decision

- **The page** (`net/src/cross-realm/preview-address-script.ts`, in the tag of the WebSocket bridge,
  behind it): `history.replaceState` to the bare address, both states of the entry kept,
  `history.length` unchanged. Only if the SW marked the document (`Server-Timing`, the one response
  header a page reads synchronously) and the Navigation API exists. The SW marks a frame's document
  when its scope is the whole origin: under a narrower one a bare reload would leave the SW.
  No mark (an older SW, a tab, a narrow scope) or no script (a CSP without inline scripts; it blocked
  the bridge before too, and `console.error` says so): the page keeps the prefix and its old routing.
- **Port and prefix are given to the script**, not read from the address: `previewPortFromPath` of
  `webSocketBridgeClientScript` became `previewPort`.
- **The SW** (`service-worker/src/preview-frames.ts`): one map, client → page of a port, or host. An
  unknown client is looked up once by its creation URL. Only a frame's first document has the prefix
  there; the next are served at their own address. So the map outlives the SW in Cache Storage, one
  record (`rifty-preview-frames`), written after a navigation, read when the SW starts and when it takes
  over from another; the first events wait for that read. That read also notes every
  other open page as the host's, so the host passes the SW by. Only a client the SW has neither served
  nor found then (an `about:` frame, a page loaded past the SW) has its first request go through
  `fetch(request)`, and only while a program's page is open or the SW, just started, reads its record.
- **A navigation without a client**, sent from this origin or without a referrer (`noreferrer`, or
  typed), is put to the pages. A page answers by evidence: what it did in the last ten seconds that
  opens a window (its link's menu too), its own navigation, a blank frame that names the address, a
  blank frame or window of its own that fired `beforeunload`. The referrer is none: host, program and
  another port can all be at `/`.
  The first yes wins; the port is of the page asked, never of the message.
- **Limit 3 s** (`PREVIEW_OPENER_TIMEOUT_MS`), then the request is the host's, with `console.warn`. A
  page that missed it is not waited for again until it answers, after a SW restart too; one that never said it listens (JSON,
  blocked script) is not asked. A host page's own navigations and requests ask nobody.
- **"Back" from another site** is a navigation without a client, and no page of the program is left to
  answer. So a frame's page that goes gives the SW its history (`navigation.entries()` at `pagehide`;
  `beforeunload` before it tells going from a removed frame), kept in the page's own entry of the map.
  Used for a frame only, when no live page says yes, and for a navigation the browser calls history's
  (`Request.isHistoryNavigation`, Chromium; Firefox has none, there any new frame at the address).
  Dropped when a page with a key of that history starts, so another frame of the port does not drop it,
  after 30 minutes, or beyond the last 64 when the map is pruned (past 256 clients). A closed port drops nothing: its server may start again. Measured
  on Chromium 148 and Firefox 150: after a link, a redirect of the program, a refused page and `go(-2)`.
- **ADR-0160**: an `about:` child claims itself, through its own controller, naming the token its
  parent was asked under; a client with an address cannot. A page is refused as a bridge owner by its
  creation URL and by the record too, so a SW restart no longer opens that door. The record is no
  boundary: a program shares the origin, and a script of its can clear it as it can unregister the SW.
- `SW_ROUTING_VERSION` `'9'`: old page and new SW, or the reverse, refuse each other as before.
- **After a SW restart** the host names its ports again, one bridge at a time, once a second. A port
  not named yet is waited for, two rounds at most and only if
  the last run served pages; it got a 503 at once before.
- **A redirect** (`service-worker/src/preview-redirect.ts`): `Location` with a loopback address and a port
  that the owner who answered named under the same token leads to that port's address in the preview.
  So another project of the page is not reached, and another tab on that port does not send the page to
  the user's machine (it gets the 503 of a port with two owners). Any other port or host is left as
  sent. The own port gets no prefix if the request had none or is a navigation: a tab, or a page whose
  CSP blocks the script, could not take it off. A relative `Location` gets the prefix only where the
  browser would lose it: a host's `fetch` of a preview address, a narrow scope. In the SW, on the way
  to the browser: a client inside the project reads the server's own header.
- **A page's own way to `http://localhost:<port>`** (a link, `location`, a form, `<meta http-equiv="refresh">`):
  the script cancels it at `navigate`, after the program had its say, and goes itself. To its own port by
  this origin; to another by `<prefix><own port>/?rifty-localhost=…`, which the SW answers with a 307 there:
  one rule with a server's redirect, method and body kept, one entry of history. The program hears one
  `navigate` of the two. It goes from the page and with the attributes of the link or form that started it (`rel`,
  `referrerpolicy`, `target`, `enctype`): that page may be another window, so its script is asked (`Symbol.for(
  'rifty.preview.source')`). A form goes again without fields and gets the data at `formdata`: fields would hide
  its methods. Such an address leads to a loopback host only: anybody can write it.
- **Back between ports**: the frame's history holds pages of both, no address says whose. A page tells its history
  as it starts and leaves, with its own entries marked (`sameDocument`); the SW keeps the port of each with the
  page and hands it to the frame's next one. On a history navigation, and only if two ports are there, it asks the
  page that goes for the key. One without the script is not asked: the last page that left that address.
- **A link with `download`**: the browser shows the SW no request of it, and the network has the host's
  page at that address. `navigate` tells of it (`downloadRequest`), so the script cancels it and the
  host's page asks for the same through a hidden frame. The frame's address ends in the link's name, the
  path to ask for is in its fragment, and the SW alone makes the answer an attachment: so the browser
  names the file (a `filename` made of the link's name gets no extension of the answer's type). In the
  host's page, not the program's: nothing for its `MutationObserver` or its CSP, and it may leave
  meanwhile (a page in a tab of its own is the host, and may not until the head is there).
  `SerializedRequest.browser` says it is no document, so no script goes into it. Rejected: a `fetch`
  into a `blob:` (a file held whole), a navigation of the page itself (`beforeunload`, one at a time).
- **The page has no `navigator.serviceWorker`** (2026-12-28). It cannot have a second service worker beside ours: a scope of an
  origin has one registration and a page one controller, both are the preview's, and the browser asks for the script
  of `register()` past every service worker, at the host's server; `Service-Worker-Allowed` changes none of it. Left
  there the property lied: `register('/sw.js')` gave the page rifty's own registration and `vite-plugin-pwa` said
  "registered"; `ready.then((r) => r.unregister())`, a habit of Create React App, took the preview away; MSW's
  documented page stayed blank. So the script takes the property off `Navigator.prototype` before the page's first, off
  a blank child's it hears of too (compat has the rest), and keeps the getter. That is a state browsers have, which
  tools look for: MSW then mocks in the page. No warning in the console: such a browser gives none. No boundary: the
  host's window still has it. Chromium 148 keeps some blank windows, without the property, for the page that comes
  (`open('/address')`, a frame at `javascript:void(0)`, one still loading that `open('', name)` finds); the script of
  that page takes the getter from a blank frame it adds and removes before the page's first script. Rejected: to put
  the property back at `pagehide` (the opener may have left by then), to spare the windows that will be kept (nothing
  tells which), and a container of ours whose `register()` refuses, as MSW and a PWA find it and stop there. An
  emulated one: `docs/backlog/epics/preview-page-service-worker`.
- The script loads when a server listens, not at the project's start (ADR-0620, ADR-0688).

## Rejected

- **An origin per port** (`5173.preview.example`), what StackBlitz does. Right by construction, but
  every host would need a wildcard domain and certificate; storage is partitioned from the host, so a
  tab of its own finds no owner; HMR, WebSocket and the owner need relays across origins.
- **307 to the prefixed address** for every document, so that the creation URL alone tells the port and
  nothing is stored. Built first; it costs the history state above.
- **Putting the prefix back**: at `pagehide` the navigation has read the address by then; at the click,
  routers read it (404), a download leaves it there, and a redirect to another site is not seen.
- **The referrer as evidence**, alone or with a blank frame somewhere in the page: it takes the host's
  popups and frames when both are at `/`.

## Consequences

- Hosts that read `frame.contentWindow.location` see the program's address: no prefix, no port.
- A host's own `fetch` listener in the same SW goes before `createPreviewInterceptor`, as sync-fs does.
- Differs from localhost, `docs/public/compat/http.md`: origin, cookies and storage shared with the
  host, `performance` names the prefixed URL in a frame's first document, a tab of its own, no CORS
  between ports, a window opened at `http://localhost:<port>`.
- Firefox 150 gets it by the evidence path (every navigation asks), measured on the SW alone. WebKit is
  not measured. Without the Navigation API both stay as they were.
- Not covered: links inside a closed shadow root; `blob:` documents and nested Workers go to the
  host, as before.
- Next: a tab of its own (its address, `POST` into it).
