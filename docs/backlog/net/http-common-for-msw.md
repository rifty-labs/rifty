---
area: net
status: draft
title: "msw 2.11 does not load: `_http_common` is absent"
created: 2026-12-27
why: "`import { setupServer } from 'msw/node'` ends with `Cannot find package '_http_common'`; msw is the usual way to answer requests in vitest and jest tests of a page"
sources: ["msw 2.11.0, vitest 5.1.2 with jsdom, Workbench, 2026-12-27"]
code: [packages/net/src/register-builtins.ts, packages/net/src/http]
---

## Context

`@mswjs/interceptors` 0.39 (`src/interceptors/ClientRequest/MockHttpSocket.ts`) imports `HTTPParser` from `_http_common` and feeds
it the bytes of a socket of its own, given to `http.request` as `createConnection`: requests with `HTTPParser.REQUEST`, answers with
`.RESPONSE`, callbacks at `kOnHeaders`, `kOnHeadersComplete`, `kOnBody`, `kOnMessageComplete`. So the name alone is not
enough: the parser must parse, and `ClientRequest` must write its bytes to the socket the agent gives.

`@mswjs/interceptors` 0.45.15, of msw 3.0.13, has no such import; not tried here.

The other absent `_http_*` names: `runtime-js/process-module-loader-surface`.
