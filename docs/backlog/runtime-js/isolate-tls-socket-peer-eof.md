---
area: runtime-js
status: draft
title: "The isolate host's `tls.TLSSocket` does not hear the end or the destruction of the stream under it, and its `end()` does not end that stream"
created: 2026-12-31
why: "a program that ends such a socket without reading it and waits for `'close'` waits for ever, and nothing says why; none in 1.5 s either when the stream under it is destroyed, and in 1.5 s after `end()` that stream gives no `'finish'`"
sources: [docs/public/compat/modules.md, docs/backlog/runtime-js/reference/isolate-tls-socket-peer-eof.mjs, docs/backlog/runtime-js/reference/isolate-tls-socket-under-stream.mjs, docs/backlog/runtime-js/reference/isolate-tls-socket-under-stream.txt]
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

The class never reads the stream it is given.

In an isolate (`runCode` of `packages/isolate-host/dist`, the isolate's main process), the stream a `Duplex` of the
program's, no data: `node docs/backlog/runtime-js/reference/isolate-tls-socket-under-stream.mjs` (after `pnpm --filter
@riftydev/isolate-host build`), `main` 3b44a6bb6e, 2027-01-02; Node v24.16.0 runs the same program (a child `node -e`).
Events in 1.5 s, `isolate-tls-socket-under-stream.txt`:

| Called | Node | isolate |
|---|---|---|
| `stream.destroy()` | `close`; destroyed | none; not destroyed |
| `stream.destroy(new Error('x'))` | `close`; destroyed | none; not destroyed |
| `socket.end()` | the stream's `finish`, `finish`; not destroyed | `finish`; not destroyed |

Over a `net.Socket`: not measured.

No package that does any of this is known.

## Challenge

challenge: 2026-12-31 — finding capture
