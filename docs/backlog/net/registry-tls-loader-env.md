---
area: net
status: draft
title: Retained registry TLS module reads the next loader's environment
created: 2026-12-17
why: A retained client can miss the named refusal of an unsupported TLS default.
sources: [docs/adr/net/0600-http-agent-and-https-agent-run-as-in-node-the-transport-takes-the-connection-node-would-make.md, docs/public/compat/http.md, tests/integration/registry-socket-tls.fault.test.ts]
code: [packages/net/src/http/registry-socket.ts, packages/runtime-js/src/builtins/null-net-stubs.ts]
---

## Context

Node v24.16.0 host, #847. Run
`pnpm test:run tests/integration/registry-socket-tls.fault.test.ts`.
Loader A sets `NODE_TLS_REJECT_UNAUTHORIZED=0`. Its registry `tls.connect`
refuses with `node:https.rejectUnauthorized`. After B starts with an empty
environment, A's retained TLS module admits the same call. Host Fetch
still rejects the untrusted chain with `UNABLE_TO_VERIFY_LEAF_SIGNATURE`.
Zero HTTP requests reach the server.

Owner net. Revisit when clients retain TLS across loaders. Compare the
loader-bound HTTP modules in `tools/node-parity-runner/cases/http/agent-startup.test.ts`.
The separate `net/https-request-tls-options-dropped` question concerns which
options have an effect, independent of which loader supplies them.
