---
area: distribution
status: draft
title: Parts of the no-COI start set that could be files read on first use
created: 2026-12-24
why: the start set + runner bundle nears its gzip cap (569 000 B, 612 000 since 2026-12-25); this is what can leave it, measured, so the next need does not measure again
sources: [tools/checks/client-bundle-budget.mjs, docs/adr/runtime-js/0661-one-copy-of-node-s-internal-errors-validators-and-assert-per-realm.md]
code: [packages/runtime-js/src/builtins/groups]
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
| WebSocket preview script | 4.3 | |
| `http2` | 2.8 | |
| `fs.cp` | 2.7 | |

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

`fetch` stays in: `Headers`/`Response` are data properties of Node's `globalThis`, a lazy one would be an accessor.

## Question

Which parts leave when room is short, and does an embedder accept a `.js` file beside the `.wasm` ones? Carrier at
hand: `loadAsset`, as for `zlib.wasm`.

## Challenge

challenge: 2026-12-24 — finding capture; no premise critic (README §Challenge)
