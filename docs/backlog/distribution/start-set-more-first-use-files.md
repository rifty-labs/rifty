---
area: distribution
status: draft
title: Parts of the no-COI start set that could be files read on first use
created: 2026-12-24
why: the start set + runner bundle nears its gzip cap (569 000 B, 619 000 since 2026-12-26); this is what can leave it, measured, so the next need does not measure again
sources: [tools/checks/client-bundle-budget.mjs, docs/adr/runtime-js/0661-one-copy-of-node-s-internal-errors-validators-and-assert-per-realm.md, docs/adr/runtime-js/0687-the-commonjs-lexer-is-cjs-module-lexer-s-js-text-held-to-its-wasm.md]
code: [packages/runtime-js/src/builtins/groups, packages/runtime-js/src/builtins/fetch, packages/net/src/http]
---

## Context

Built and measured 2026-12-25, not shipped (manager): `readline` and deep equality as files read on first use, the
preview script minified. **No speed gain**; what it gives is room: start set + runner 559 590 → 539 131 B gzip.

First open, after − before, median (95 %), 11 alternated pairs; no-COI SDK, `createSandbox` + the program's start,
cold HTTP cache, headless Chromium, machine under load (~40 on 32 CPUs):

| program | KB gzip | localhost | 10 Mbit/s, 40 ms per request |
|---|---|---|---|
| Express | −22.5 | −17 ms (−72…+22) | +12 ms (−38…+149) |
| Vite `dev` | −7.0, one more request (`readline`) | +6 ms (−135…+143) | +80 ms (−36…+171) |

The bytes alone are worth ~18 and ~6 ms of 2–4 s at 10 Mbit/s: below what this run resolves. Playground not measured.

Cost: two more files every host must serve, a 54-file diff.

Back to it when the cap is reached and cannot be raised (a PR that needs room raises it, with the reason), or when a
slow network becomes a target.

Removable, KB gzip (1000 B), each alone, after ADR-0661, on `e6705c30e`:

| part | KB | who loads it (Node v24.16.0, program start) |
|---|---|---|
| `fetch`/undici classes | 32.0 | axios, Nest; rifty's http server itself (`Request`/`Response`/`Headers`) |
| `readline` | 16.7 | Vite `dev`/`build`, prettier |
| `perf_hooks` | 9.3 | |
| `vm` | 6.6 | webpack |
| `url.parse` | 6.6 | |
| `lib/zlib.js` | 6.0 | |
| deep equality | 5.1 | |
| `wasi` | 4.8 | |
| WebSocket preview script | 4.3 (minified 2026-12-26) | |
| `http2` | 2.8 (2.2 since 2026-12-27) | |
| `fs.cp` | gone 2026-12-27 | |

Together (upper bound): `readline`+`vm` 23.5; `readline`+`vm`+`wasi`+`http2`+deep equality+`fs.cp`+the preview
script 43.1. Before ADR-0661: `net`+`http` 41.7, acorn 34.7, web streams 22.7, `child_process` 18.6
(Express and every http program load `child_process`).

Cost, Chromium on localhost, median of 8 on a loaded machine: `readline` 2.4 ms at its first `require` (55 KB),
`fetch` 4.6 ms; one request per file per realm.

What each file brings:
- no file served: the module throws by name; Vite does not start without `readline`;
- embedders copy `.wasm` files today; a `.js` file is one more README line (`node:test` has the same need);
- a document in `pagehide`, or under a policy without sync XHR, and a service worker: the first `require` throws
  by name;
- the no-COI SDK needs the file only where the entry lists the group; the isolate keeps it inline;
- jsdom 26 as a host: `file:` assets first (branch `t3/zlib-wasm-under-jsdom`).

### Measured again 2026-12-26, on main `448283f79` + PR #1711 (gzip 612 596 of the cap's 619 000)

Taken: the CommonJS lexer's JS text instead of its wasm (−4.5 KB) and the WebSocket bridge's text minified (−1.8)
(ADR-0687); 2026-12-27 `fs.cp`, zlib's and Brotli's JS inside their wasm, HTTP/2 names by rule (ADR-0640). Built and taken out: the `v8`
serializer (−4.6): its classes stay behind, and a wrapper's frame costs the program's own in a stack (ADR-0640).

Largest left: Node's `fetch` classes (`builtins/fetch/generated/classes.js`, 108 292 B, 31 768 gzip; −33.6 KB with what only they
use), then Node's web streams (`node-webstreams.js`, 77 136 / 20 028; −20.3), which only leave after them. Built without
each part, not shipped. Calls neither (Node v24.16.0, whole run): Express, Koa, socket.io, commander, eslint, tsc,
prettier, Vite 7 and 8 `build` and `dev`. Hono and axios call `fetch`'s classes.

Why not yet: rifty's own HTTP carries messages in the program realm's `Request`/`Response`/`Headers`
(`net/src/registry.ts`, `net/src/net.ts`, `net/src/http/{decoded-headers,exchange,request,server,registry-request,reply,registry-route}.ts`,
`net/src/cross-realm/{preview-port,preview-transport-error,loopback}.ts`), so every server would load the file. The
browser's own classes cannot stand in: `Response` drops `Set-Cookie`, `Request` drops the forbidden headers. npm's
install in the no-COI owner goes through them too (`createNodeNetworkFetch`, `responseFromHost`).

Order:
1. a carrier of `net`'s own (method, URL, header pairs, body stream) instead of the three classes; a move of Node's HTTP
   client to a virtual connection, now probed, may bring it;
2. the classes as a first-use file;
3. web streams as a first-use file.

Open in 2: Node's `Headers`/`Response`/`Request`/`FormData` are data properties of `globalThis`; a first-use one is an
accessor, seen by `Object.getOwnPropertyDescriptor`.

## Question

Which parts leave when room is short, and does an embedder accept a `.js` file beside the `.wasm` ones? Carrier at
hand: `loadAsset`, as for `zlib.wasm`.

## Challenge

challenge: 2026-12-24 — finding capture; no premise critic (README §Challenge)
