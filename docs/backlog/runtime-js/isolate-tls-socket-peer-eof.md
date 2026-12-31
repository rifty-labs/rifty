---
area: runtime-js
status: draft
title: The isolate host's `tls.TLSSocket` does not hear the end of the stream under it
created: 2026-12-31
why: "a program that ends such a socket without reading it and waits for `'close'` waits for ever, and nothing says why"
sources: [docs/public/compat/modules.md, docs/backlog/runtime-js/reference/isolate-tls-socket-peer-eof.mjs]
code: [packages/runtime-js/src/builtins/node-members/tls-classes.ts]
---

## Context

`new tls.TLSSocket(stream)` without `node-crypto.wasm` (compat `node:tls` in the isolate host, ❌).
Over a stream at EOF, not read yet. Events in 1.5 s, 2026-12-31, Node v24.16.0; the rifty class ran in Node from the sources, not in an isolate:

| Called | Node | rifty |
|---|---|---|
| nothing | `end` | none |
| `end()` | `end`, `finish`, `close` | `finish`; not destroyed |
| `resume()`, `end()` | `end`, `finish`, `close` | `'error'` `tls.TLSSocket.read`, `close` |

`pnpm exec tsx docs/backlog/runtime-js/reference/isolate-tls-socket-peer-eof.mjs node|rifty`.

The class never reads the stream it is given; only a read of the socket itself refuses by name.

No package that does this is known.

## Challenge

challenge: 2026-12-31 — finding capture
