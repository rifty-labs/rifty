---
area: net
status: draft
title: "dgram: three ways to call bind that listen, where bind is refused"
created: 2027-01-01
why: "`bind({ port: 0, exclusive: true }, null)`, `bind` on a Proxy of the socket and `bind(other._handle)` say `'listening'`, and no other program's datagram comes; no application is known to do any of them"
sources: [docs/backlog/net/reference/dgram-implicit-bind/program.cjs, "PR #2273, 2027-01-01", "PR #1891, review finding 2"]
code: [packages/runtime-js/src/builtins/node-sockets/sockets.ts, packages/runtime-js/src/builtins/node-sockets/udp.ts, tools/publishing/node-sockets/vendor/lib/dgram.js]
---

## Context

`bind` of the program is refused by name (`net/udp-between-programs`); the one Node's `send` and `connect` make of
an unbound socket works. Both come to the same public method, `this.bind({ port: 0, exclusive: true }, null)`.
`sockets.ts` tells them apart and notes the program's in `programsOwn`; `UDP.#bind` of `udp.ts` refuses what is
noted there. Three ways lead past it:

1. **Node's own shape.** `isImplicit` takes the second argument `null` and a first one whose `port` is 0 and
   `exclusive` is `true`, with two own enumerable string keys. What follows the `null` is not looked at.
2. **`this` is not the socket**: `new Proxy(socket, {})`, `Object.create(socket)`. `programsOwn` has `this`,
   `UDP.#bind` asks for the socket itself. Port 0 (or none) with a truthy `exclusive`, or any such `bind` of a
   socket made with `reusePort`, listens; another port, or neither of the two, is refused.
3. **A handle**: `bind(other._handle)` (deprecated, DEP0112), or any object with a `recvStart` method. Node takes
   it over and never comes to `UDP.#bind`.

`reference/dgram-implicit-bind/`: `program.cjs` in Node v24.16.0 (`node.txt`) and in rifty at `b80710ec33`
(`rifty.txt`), by `run.mts`, 2027-01-01. In each of the three both say `'listening'`. In rifty a callback given
to `bind` is not called, and a datagram the same program sends to the port, which comes in Node, is refused in
`send` (run for 1 and 3).

Parity `dgram/bind-forms` holds 34 forms on a plain socket: 30 as Node or refused, four of way 1 declared. It reds
when one more of them listens and when one of the four is refused.

Differences of `bind` beside it, same probe:

| program | Node | rifty |
|---|---|---|
| the program's `bind` over the socket's gives Node's a callback; `send` of the unbound socket | the callback is called | it is not; the datagram is sent in both |
| listeners `bind(0, cb)` adds of `'listening'` and of `'error'` | 1 and 1 | 0 and 0: `cb` is cut off |
| `bind(1.5)`, `bind(80)`, not as root | `EACCES` | `NotImplementedError` |

## Why it stays

The call to mark is in Node's `lib/dgram.js`, which is vendored unedited (ADR-0574). Two ways around it were
built: each a patch to `b80710ec33`, then `pnpm node-sockets:generate`, its output beside it. Both close way 1 for a
socket that has not sent, neither touches 2 and 3:

- `window.patch`: the shape counts only while that socket's `send` or `connect` runs. A regression: a `bind` of
  the program's over the socket's that calls Node's a tick later (`send` and `connect` work in Node and on main)
  gets `NotImplementedError` (`rifty-window.txt`).
- `weakset.patch`: the shape counts once the socket's `send` or `connect` was called. That program works; after a
  `send` that threw on its arguments the hole is open as before (`rifty-weakset.txt`).

In both, a getter of the list given to `send` can still bind so.

## Next

Nothing, until a real program does one of them. Then, not tried:

- way 1: a mark that goes with the arguments of Node's two calls, so that a later call by the program's own `bind`
  keeps it. That is an edit of the vendored source at generation: ADR-0574 has to allow it for `lib/dgram.js`;
- way 2: the refusal kept for the handle's socket, not for `this`;
- way 3: a refusal of its own, before Node's `bind`.

`net/udp-between-programs` done removes the item: then every `bind` listens.
