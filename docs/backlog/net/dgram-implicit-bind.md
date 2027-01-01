---
area: net
status: draft
title: "dgram: the bind that send and connect make, written by the program, listens"
created: 2027-01-01
why: "`bind({ port: 0, exclusive: true }, null)` says `'listening'` and a port where every other form is refused by name, and no other program's datagram comes; no application is known to write it"
sources: [docs/backlog/net/reference/dgram-implicit-bind/program.cjs, "PR #2273, 2027-01-01", "PR #1891, review finding 2"]
code: [packages/runtime-js/src/builtins/node-sockets/sockets.ts, packages/runtime-js/src/builtins/node-sockets/udp.ts, tools/publishing/node-sockets/vendor/lib/dgram.js]
---

## Context

`bind` of the program is refused (`net/udp-between-programs`); the one Node's `send` and `connect` make of an
unbound socket works. Both come to the same public method: `this.bind({ port: 0, exclusive: true }, null)`.
`sockets.ts` knows Node's by that shape (`isImplicit`), so the program's own of the shape passes too.

`reference/dgram-implicit-bind/`: `program.cjs` in Node v24.16.0 (`node.txt`) and in rifty at `b80710ec33`
(`rifty.txt`), by `run.mts`, 2027-01-01. `implicit` is `{ port: 0, exclusive: true }`:

| program | Node | rifty |
|---|---|---|
| `bind(implicit, null)`, `bind(implicit, null, null)`, `bind({ exclusive: true, port: 0 }, null)` | `'listening'` | `'listening'`, where `bind(implicit)` is `NotImplementedError` |
| `bind(implicit, null, cb)` | `'listening'`, `cb` | `'listening'`, no `cb` |
| a datagram of the same program to that port | comes | `send`: `NotImplementedError` |
| `bind(implicit)`, with `null` or without, called on `new Proxy(socket, {})` or `Object.create(socket)`; `bind(0)` on such a Proxy, the socket made with `reusePort` | `'listening'` | `'listening'`: the refusal is kept for `this`, `udp.ts` asks for the socket itself |

Parity `dgram/bind-forms` holds 34 forms on a plain socket: 30 as Node or refused, these four declared. It reds
when one more listens and when one of the four is refused.

Differences of `bind` beside it, same probe:

| program | Node | rifty |
|---|---|---|
| the program's `bind` over the socket's gives Node's a callback; `send` of the unbound socket | the callback is called | it is not; the datagram is sent in both |
| listeners `bind(0, cb)` adds of `'listening'` and of `'error'` | 1 and 1 | 0 and 0: `cb` is cut off |
| `bind(1.5)`, `bind(80)`, not as root | `EACCES` | `NotImplementedError` |

## Why it stays

The call to mark is in Node's `lib/dgram.js`, which is vendored unedited (ADR-0574). Two ways around it were
built: each a patch to `b80710ec33`, then `pnpm node-sockets:generate`, its output beside it. Both refuse the four
forms, neither the Proxy rows:

- `window.patch`: the shape counts only while that socket's `send` or `connect` runs. A regression: a `bind` of
  the program's over the socket's that calls Node's a tick later (`send` and `connect` work in Node and on main)
  gets `NotImplementedError` (`rifty-window.txt`).
- `weakset.patch`: the shape counts once the socket's `send` or `connect` was called. That row works; after a
  `send` that threw on its arguments the hole is open as before (`rifty-weakset.txt`).

In both, a getter of the list given to `send` can still bind so.

## Next

Nothing, until a real program writes the form. Then, not tried: a mark that goes with the arguments of Node's two
calls, so that a later call by the program's own `bind` keeps it. That is an edit of the vendored source at
generation: ADR-0574 has to allow it for `lib/dgram.js`. The refusal is to be kept for the handle's socket, not
for `this`. `net/udp-between-programs` done removes the item: then every `bind` listens.
