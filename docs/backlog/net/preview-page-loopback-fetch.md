---
area: net
status: draft
title: A preview page's request to http://localhost:<port> reaches the user's machine, not the project
created: 2027-01-02
why: A frontend on one port calling its Express API on another by `http://localhost:<port>` is the mission's first scenario; ADR-0676 §1 says the preview page takes the loopback rule too, yet its `fetch` and every subresource reach the user's machine (S2)
sources: ["C72 step 1, Chromium 148 (Playwright 1.60) beside two Node 24.16 servers, COI and no-COI, http and https sites, on #2333's branch c011577f0b: C72/out in the fixes-3 evidence", "C07 review on main d6488c5f3f, found-on-main 1 and 2: C07/review/preview/rv-base.txt in the fixes-3 evidence", ADR-0676, ADR-0702]
code: [packages/service-worker/src/preview-bridge.ts, packages/service-worker/src/route-preview.ts, packages/net/src/cross-realm/preview-request-headers.ts]
---

## Context

A page of the program on port A asks `http://localhost:B/…`; the project listens on B. `preview-bridge.ts`
leaves every request to another origin to the browser (`if (url.origin !== scopeOrigin) return;`), and the
page's origin is the site's, so the request goes to the user's machine. Links, forms, redirects and
`WebSocket` to the same address reach the project (the page's script and the bridge route them).

| page asks B by `http://localhost:B` | Chromium + Node (reference) | rifty, COI and no-COI |
|---|---|---|
| `fetch`, XHR, every loopback spelling (`127.1`, `0`, `[::1]`, `localhost.`, …) | B answers | the machine answers, B never hears it |
| `<img>`, `<script>`, `<link rel=stylesheet>`, `<script type=module>`, `import()`, `EventSource`, `sendBeacon` | B answers | the machine |
| a Worker's `fetch` and `importScripts`, a `blob:` Worker's too | B answers | the machine |
| the same from a public `https:` site | Local Network Access refuses it unless granted | refused, granted: the machine |
| a port nobody listens on | `Failed to fetch` | `Failed to fetch` |
| `foo.localhost:<port>` | the machine | the machine |

Public `https:` site (no-COI, `--ip-address-space-overrides=127.0.0.1:<port>=public`): every request above and
all 12 spellings fail (`Failed to fetch` / `error`; `sendBeacon` returns `true`, nothing is heard), console
`Permission was denied for this request to access the loopback address space`. Headless Chromium refuses by
itself; whether a normal window asks the user for local network access was not seen.

Beside it, on main `d6488c5f3f` (Chromium COI; C72 on `c011577f0b`, COI and no-COI):

- a link of the page to a loopback port no program listens on reaches the machine (its server hears
  `GET /c?k=link-q`); a `WebSocket` there closes with 1006 and the machine hears nothing. Node: both reach that
  port's server. ADR-0676 makes a guest's loopback the project, ADR-0702 refuses `ws://localhost:<nobody>`:
  the link agrees with neither;
- `http://ｌocalhost:B` (a full-width letter), the project listening on B: link and form reach the machine
  (it hears `GET /link`, `POST /form`), a redirect of the project's server there answers 502
  (`socket hang up`), a `WebSocket` 1006. Every other spelling of C07's eleven reaches the project.

The service worker sees each of these requests (COI, no-COI, `https:` site, public or not: it answers before
mixed content and Local Network Access are checked). Routing them as `/preview/<port>/` requests are routed
is one condition in `preview-bridge.ts` (probe: `C72/probes/probe-fix-1.patch`, 11 lines); with it the
server hears what Node's does (`Origin`, `Referer`, `Sec-Fetch-Site/-Mode/-Dest`, `Cookie` by
`credentials`), but the page is answered as by its own origin:

| with the probe | reference | probe |
|---|---|---|
| answer without `Access-Control-Allow-Origin` (GET, XHR, `import()`) | `TypeError` | read |
| JSON `POST`, `PUT`, a custom header | `OPTIONS` first; refused preflight: no request | no `OPTIONS`; the request runs |
| `credentials: 'include'` with `Access-Control-Allow-Origin: *` | `TypeError` | read |
| headers outside the safelist and `Access-Control-Expose-Headers` | hidden | read |
| `Response.type` | `cors`; `no-cors`: `opaque`, status 0, no body | `basic`, body read |
| `127.0.0.1:B`, `[::1]:B`, `localhost.:B` | `Host` as written, `Sec-Fetch-Site: cross-site` | `Host: localhost:B`, `same-site` |
| redirect B → A | second request `Origin: null`, `same-site` | no `Origin`, `same-origin` |
| redirect, `response.url` | `http://localhost:B/…` | `<site>/preview/B/…` |
| port the project does not listen on | the machine's answer, or `Failed to fetch` | 503 `No client to serve preview port` |
| `blob:` Worker | B | the machine (its client is not known to the frames) |
| page on an `https:` site | `Referer` as on `http://localhost:A` | none (the browser's downgrade) |

Not checked: Firefox, WebKit; Chromium's Local Network Access prompt in a normal window; `<iframe>`/`<object>`
on `localhost:B`; `fetch` from a SharedWorker; `Access-Control-Max-Age`.

## What it would take

- Routing: the condition above, a project-port check that leaves other ports as they are (or `ECONNREFUSED`
  as ADR-0676 gives a guest), a `blob:` Worker's client found as `frames.identify` finds others, `Host` and
  `Sec-Fetch-Site` of the spelling asked, the redirect's own address kept.
- CORS, which the browser does not apply to an answer a service worker makes: preflight (`OPTIONS`, methods,
  headers, credentials, `Access-Control-Max-Age`), the check of each answer and each redirect hop, the tainted
  origin, the filter of headers. No such mechanism exists in rifty; the `/preview/<port>/` form has none either
  (compat: "preceded by no `OPTIONS` and its answer needs no CORS headers").
- Left different whatever is built: a service worker makes no `cors` or `opaque` response, so `Response.type`
  is `basic` and a `no-cors` answer is readable.

## Question

Owner: the user. Which of three?

1. Ship the routing alone, its CORS difference declared (a page reads answers a browser refuses, a request
   runs whose preflight a browser would refuse).
2. Ship it only together with a CORS check in the bridge.
3. Leave it as declared: such a request reaches the user's machine (compat `http.md`, "Whose request a server
   of the preview is told").
