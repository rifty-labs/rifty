---
area: net
status: draft
title: HTTP/2 between a project's programs
created: 2026-12-29
why: "`http2.createServer`, `http2.connect` and `http2.createSecureServer` without `allowHTTP1` refuse by name, so a gRPC client and server of one project cannot talk: `@grpc/grpc-js` has no other transport"
user_story: As a developer whose project has a gRPC service and its client, I want both to run in rifty as they do on my machine, but today `bindAsync` answers `Not implemented: http2.createServer`
blocked_by: []
sources: [ADR-0739, docs/public/compat/http.md]
code: [packages/runtime-js/src/builtins/null-net-stubs.ts]
---

## Context

The first program that does not start at all without it: NestJS' own sample `sample/04-grpc` (12.6.2, server and
client in one application). It installs and builds; `npm run start:prod` ends with code 1 at `http2.createServer` in
`Server.bindManyPorts`, its HTTP part too (browser, 2026-12-29; Node serves `/hero`). OpenTelemetry's gRPC exporter
without a collector says what it says in Node.

Not taken yet (2026-12-29): large, and HTTP/2 to a host outside stays out of reach (a page has no sockets). `@grpc/grpc-js` stands in 10 of 111 surveyed lock files
(habitica, insomnia, folo, gemini-cli, immich, uptime-kuma, nest, bruno, excalidraw, date-fns): in the tree, which
does not say that they call it.

What `@grpc/grpc-js` 1.14.7 meets (`main` 4ec9cec0de with `dns.Resolver`): it loads, `new Server()` works,
`bindAsync` hands its callback the refusal of `http2.createServer`, a call ends in `14 UNAVAILABLE … Not
implemented: http2.connect`.

## Way

As TLS (ADR-0739), Node v24.16.0's own:

- C++ `src/node_http2.cc` (3630 lines) and `deps/nghttp2` (C, 23,352 lines in `lib/`) compiled to wasm, beside OpenSSL or in a
  file of its own; the size is not measured.
- JS `lib/internal/http2/{core,compat,util}.js` (5751 lines), unedited, over the project's sockets.
- Proof: Node's `test/parallel/test-http2-*` (268 files), a gRPC client and server in two processes.

It needs an ADR first: the wasm's size at first use, and whether `http2.createSecureServer({ allowHTTP1: true })`
(HTTP/1.1 alone since ADR-0739) offers `h2` then.

## Take it when

A project that calls HTTP/2 between its own programs is named.
