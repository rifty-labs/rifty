---
area: runtime-js
status: draft
title: The isolate host's `tls.TLSSocket` is silent in two places
created: 2026-12-31
why: "a program that waits there for `'close'` or `'secureConnect'` waits for ever, and nothing says why"
sources: [docs/public/compat/modules.md, docs/backlog/runtime-js/reference/isolate-tls-socket-silent-places.mjs]
code: [packages/runtime-js/src/builtins/node-members/tls-classes.ts]
---

## Context

`new tls.TLSSocket(stream)` without `node-crypto.wasm` (compat `node:tls` in the isolate host, ❌).
Events in 1.5 s, 2026-12-31, Node v24.16.0; the rifty class ran in Node from the sources, not in an isolate:

| Stream under it | Called | Node | rifty |
|---|---|---|---|
| ended | nothing | `end` | none |
| ended | `end()` | `end`, `finish`, `close` | `finish`; not destroyed |
| ended | `resume()`, `end()` | `end`, `finish`, `close` | `'error'` `tls.TLSSocket.read`, `close` |
| open | `on('secureConnect')` | waits for the peer | throws `tls.TLSSocket.secureConnect` |
| open | `removeAllListeners()`, `on('secureConnect')` | waits for the peer | waits, no throw |

`pnpm exec tsx docs/backlog/runtime-js/reference/isolate-tls-socket-silent-places.mjs node|rifty`.

- The class never reads the stream it is given; only a read of the socket itself refuses by name.
- The refusal of a handshake listener is itself a `'newListener'` listener, which `removeAllListeners()` takes off.

No package that does either is known.

## Challenge

challenge: 2026-12-31 — finding capture
