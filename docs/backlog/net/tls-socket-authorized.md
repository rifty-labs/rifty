---
area: net
status: draft
title: Reading `authorized` of an https response's socket throws
created: 2026-12-27
why: "`yarn install` (yarn 1) and every program over the `request` package with `strictSSL` stop at the first https response"
sources: [docs/public/compat/http.md, packages/net/src/http/registry-socket.fault.test.ts]
code: [packages/net/src/http/client-socket.ts, packages/net/src/http/registry-socket.ts]
---

## Context

`request.js` reads `response.socket.authorized` after the response's head and fails when it is false.
rifty throws `NotImplementedError('tls.TLSSocket.authorized')` (compat http ❌).

Measured 2026-12-27, yarn 1.22.22, COI: with both getters answering `true` for the probe,
`yarn install` of `ms` exits 0 and writes the package and the lockfile, as in Node.

What is known: a response came over `fetch`, so the browser accepted the peer's certificate, and
options that would change that are refused. Before the head nothing is known; Node answers `false`
before `'secureConnect'`. `getPeerCertificate()` and `getCipher()` stay refusals.

## Challenge

challenge: 2026-12-27 — finding capture
