---
area: net
status: draft
title: net.Server and http.Server have no ref()/unref()
created: 2026-12-20
why: a server's `unref()` is a `TypeError` in rifty (Node: a function that returns the server); @pnpm/wasm's lock registry calls it in its listen callback
user_story: As a developer running @pnpm/wasm 12.30.1 `install` in rifty, I want its lock registry's `server.unref()` to work as in Node, but today it throws `TypeError: server.unref is not a function`
sources: [~/rifty-npm-pnpm-research/shell-scripts/survey/survey.md §pnpm 12 measured B5/B6 (2026-12-20), in-process probe 2026-12-20 on t3/builtin-export-names-link vs Node v24.16.0]
code: [packages/net/src/net.ts, packages/net/src/http/server.ts]
---

## Context

`packages/net/src/net.ts` `class Server` has `listen`, `address`, `close`; no `ref`/`unref`.
`http.Server` (`http/server.ts`) neither. Probe 2026-12-20 (rifty `node:net`/`node:http` via
`loadBuiltin` in vitest; Node v24.16.0 `node -e`):

| | rifty | Node |
|---|---|---|
| `typeof net.createServer().unref` / `.ref` | `undefined` / `undefined` | `function` / `function` |
| `net.createServer().unref()` | `TypeError: s.unref is not a function` | returns the server |
| `http.createServer().unref()` | same `TypeError` | returns the server |

Consumer: `@pnpm/wasm` 12.30.1 `dist/host/lock-registry.mjs:126` —
`server.listen({ host: '127.0.0.1', port: 29753, exclusive: true }, () => { server.unref(); … })`
(survey B5/B6 stop 2, rifty at `c0ed2d077`). Unseamed, pnpm stops earlier at `fs.linkSync` (stop 1,
`backlog/runtime-js/fs-hard-links`); the survey reached `unref` only through a probe-only seam
that makes `linkSync` throw EPERM. Not a loud gap: a bare
`TypeError`. Compat: `docs/public/compat/http.md` row `server.ref()` / `unref()` ❌.

Open: what `unref()` means for rifty's process lifetime — whether a listening virtual-registry
server holds the process alive today (and so what an unref'd one must release) is unmeasured, as is
Node's exit behavior with an unref'd listening server in this scenario. Existing hold mechanism:
the registry socket's `ref`/`unref` over `nodeNetworkLoop`
(`packages/net/src/http/registry-socket.ts`); servers take no part in it.

## Challenge

challenge: none — factual capture (README §Challenge).
