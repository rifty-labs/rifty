---
area: distribution
status: draft
title: Node's fetch classes and web streams are 52 KB gzipped of the no-COI start set, held there by rifty's own HTTP
created: 2026-12-27
why: every no-COI start loads 187 KB (52.4 KB gzipped) of Node's fetch classes and web streams, a twelfth of the set, though most programs never call them
sources: [docs/backlog/distribution/start-set-more-first-use-files.md, docs/adr/runtime-js/0640-files-a-program-s-first-use-reads-one-reader-one-place-one-override.md]
code: [packages/runtime-js/src/builtins/fetch/generated/classes.js, packages/net/src/registry.ts, packages/net/src/http]
---

## Context

Measured 2026-12-27 on `a15f96105` + PR #1802 (esbuild, gzip per chunk): without the classes −32.3 KB, without them and
the web streams −52.4 KB (−187 359 B minified). Web streams leave only after the classes, which use them.

Measured 2026-12-26 on `448283f79` + PR #1711:
the classes (`builtins/fetch/generated/classes.js`, 108 292 B, 31 768 gzip; −33.6 KB with what only they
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

Does `net` get a carrier of its own (step 1), and does a program see the accessor (step 2)? Steps 1 and 2 are in
`net/src/http`, step 3 is not.

## Challenge

challenge: 2026-12-27 — finding capture; no premise critic (README §Challenge)
