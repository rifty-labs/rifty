---
area: distribution
status: draft
title: Parts of the no-COI start set that could be files read on first use
created: 2026-12-24
why: the start set + runner bundle nears its gzip cap (569 000 B, 608 000 since 2026-12-27, 616 000 since 2027-01-01); this is what can leave it, measured, so the next need does not measure again
sources: [tools/checks/client-bundle-budget.mjs, docs/adr/runtime-js/0661-one-copy-of-node-s-internal-errors-validators-and-assert-per-realm.md, docs/adr/runtime-js/0687-the-commonjs-lexer-is-js-text-that-answers-as-node-s-own.md]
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
| deep equality | gone 2026-12-27 | |
| `wasi` | 4.8 | |
| WebSocket preview script | 4.3 (minified 2026-12-26) | |
| `http2` | 2.8 (`http2.constants` 2.1: to a file 2026-12-27, back 2026-12-28) | |
| `fs.cp` | gone 2026-12-27 | |

Together (upper bound): `readline`+`vm` 23.5; `readline`+`vm`+`wasi`+`http2`+deep equality+`fs.cp`+the preview
script 43.1. Before ADR-0661: `net`+`http` 41.7, acorn 34.7, web streams 22.7, `child_process` 18.6
(Express and every http program load `child_process`).

Cost, Chromium on localhost, median of 8 on a loaded machine: `readline` 2.4 ms at its first `require` (55 KB),
`fetch` 4.6 ms; one request per file per realm.

What each file brings:
- no file served: the module throws by name; Vite does not start without `readline`;
- embedders copy `.wasm` files today; a `.js` file is one more README line;
- a document in `pagehide`, or under a policy without sync XHR, and a service worker: the first `require` throws
  by name;
- the no-COI SDK needs the file only where the entry lists the group; the isolate keeps it inline;
- jsdom 26 as a host: `file:` assets first (branch `t3/zlib-wasm-under-jsdom`).

### Measured again 2026-12-26, on main `448283f79` + PR #1711 (gzip 612 596 of the cap's 619 000)

Taken: a JS CommonJS lexer instead of the wasm one (−4.5 KB) and the WebSocket bridge's text minified (−1.8)
(ADR-0687); 2026-12-27 `fs.cp`, zlib's and Brotli's JS inside their wasm, HTTP/2 names by rule (ADR-0640). Built and taken out: the `v8`
serializer (−4.6): its classes stay behind, and a wrapper's frame costs the program's own in a stack (ADR-0640).

2026-12-27, who loads what, 23 programs on Node 24.16.0 (Express, Koa, Fastify, Hono, Nest, socket.io, axios, commander,
inquirer, Vite 7 `dev` and `build`, Vitest 3, Jest 30, Mocha, ESLint, Prettier, tsc, tsx, webpack, rollup, Sass, Astro
`--version`, a Next `build` that failed). KB gzip, upper bound, on `a15f96105` + PR #1802:

| part | KB | who |
|---|---|---|
| Node's `fetch` classes and web streams | 52.4 | `start-set-fetch-classes.md` |
| the shell of `child_process` | 14.6 | any `exec` |
| `readline` | 13.6 | Vite, Vitest, Prettier, inquirer, Sass, Next |
| `perf_hooks` | 8.9 | all: the global `performance` |
| `wasi` | 7.2 | none here; Vite 8 in rifty, in each rolldown thread: not taken (ADR-0640) |
| `url.parse`/`format`/`resolve` | 6.6 | `url.format`: axios; the class `Url` needs wrappers, a frame each |
| `lib/zlib.js` | 6.1 | Express and most tools at `require` |
| deep equality | 5.6 | taken 2026-12-27 |
| `v8` serializer | 5.5 | wrappers, a frame each (ADR-0640) |
| `worker_threads` 4.1, `vm` 3.5, `http2`+`tls`+`dgram` 3.1 | | |

Not to be taken again: `http2.constants` (ADR-0640, 2026-12-28). Vite and Vitest load `http2` at every start, so its file
was a request at each: 60 ms of 484 at 50 ms a request.

Rejected 2026-12-28: `<link rel="prefetch">` of `node-assert.js` in the Playground's page. Cold browser, 50 ms, 20 Mbit/s,
15 pairs: the request Vite waits for 57–64 → 2–4 ms, its `ready in` 564 → 525 ms (median of the pair differences 45). Once
per browser and release, inside an opening of 6.5 s that shows no difference; later starts read the browser's cache.

2026-12-28, `readline` built again as a file (−12.7 KB), not taken: in a terminal `vite dev` calls it before it is ready, 454 → 513 ms at 50 ms per request, 20 Mbit/s (the bytes are worth ~5 ms).

## Question

Which parts leave when room is short, and does an embedder accept a `.js` file beside the `.wasm` ones? Carrier at
hand: `loadAsset`, as for `zlib.wasm`.

## Challenge

challenge: 2026-12-24 — finding capture; no premise critic (README §Challenge)

Gone 2026-12-29: the option table, `--check`, `FileHandle` (−7.4 together), the `.env` parser and a client's WebSocket upgrade (−2.0). Left, upper bounds in B gzip on `c140967f7c`, 19 programs run on
Node: `spawnSync`/`execSync`/`execFileSync` 1 558 (2 000 with #2040; after the synchronous children without COI). With a price: `readline` 13 477
(a request at Vite's first start), `wasi` 6 225 (each rolldown thread of Vite 8). Not to defer: `serialization: 'advanced'`
(a Worker's fatal error), `fs.watch`, sha512, the lexer, `fatal-report`.

2027-01-01, cap 608 000 → 616 000 B gzip. Waits for the owner's decision, it changes behavior: #2117 frees 7 229 B gzip of start set + runner (another manager's estimate, not measured here: on its merge with main `8d12a8fedf` 1 769 224/607 900 → 1 749 013/600 671), but the first `url.parse`/`format`/`resolve` reads `node-members.js` and throws, naming it, without it; in a sandbox without `toolchain` the first child in its parent's thread `import()`s a chunk, a request, and without it ends with 1 (both read in its diff, not run here).
