---
area: net
status: draft
title: An outside server's redirect to a loopback address reaches the user's machine
created: 2027-01-01
why: ADR-0676 says a guest's loopback is the project and never the machine's own localhost, but a redirect an outside server answers with is followed by the browser itself, so `fetch` and `http.get` get the user's machine's answer where Node gets its own server's
sources: ["C07 redirect probe, Chromium COI, 2027-01-01: fix/redirect/coi.txt in the fixes-3 evidence"]
code: [packages/net/src/http/registry-route.ts, packages/runtime-js/src/builtins/fetch/network.ts, packages/io/src/host-fetch.ts]
---

## Context

An outside server (in the tests: `outside.localhost`) answers `302` or `307` with `Location: http://127.0.0.1:<port>/`.
The same happens for `localhost`, `[::1]`, `0x7f.1` and `127.1`. A server on the machine's own loopback at that port
hears `GET`, and the program gets its answer:

| Guest call | rifty (COI) | Node 24.16 |
|---|---|---|
| `fetch(url)` | `200`, the machine's server answers | follows to its own server at that port |
| `http.get(url)` | `200`, the machine's server answers (the browser followed; `net/http-client-egress-follows-redirects`) | `302` and its `location`: Node's `http` follows nothing |
| `fetch(url, { redirect: 'manual' })` | `NotImplementedError` `fetch.opaqueResponse` | `302` |
| `new WebSocket(url)` | `error`, nothing followed | `error` |

This is on main too; C07 leaves it as it was. The page's `fetch` follows the redirect before rifty sees it. In
`manual` mode a cross-origin answer is an `opaqueredirect`: it carries no `Location`, so rifty cannot check each
hop and follow it itself.

## What it would take

- Checking every hop: the browser offers no way to read a cross-origin redirect's target before it follows it.
- `redirect: 'error'` on every outside request from net: no redirect would reach the user's machine. The cost is
  that every ordinary outside redirect fails too: CDNs, `http → https`, npm tarball hosts, OAuth. `http.get` would
  still get Node's `30x` only where it is same-origin or CORS-readable.
- Checking `response.url` after the fact (`redirected` and a loopback URL) comes too late: the request has
  already gone out. It would only hide the answer.
- Not measured: Chromium's Local Network Access for a public outside server (a permission prompt) may stop the
  hop there.

## Question

Is refusing outside redirects (Node's `http` never follows them anyway) worth breaking guest `fetch`'s followed
redirects, or does the machine's loopback stay reachable this way, declared in compat?
