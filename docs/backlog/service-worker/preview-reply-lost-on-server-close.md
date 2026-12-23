---
area: service-worker
status: draft
title: A handler that closes its server can lose its reply to the preview
created: 2026-12-23
why: "the page drops a port's bridge when the server stops listening, with the reply still on its way: a CLI login page (`res.end(...)`, then `server.close()`) can show 502 `preview-port bridge disposed`, Node's client gets the page"
user_story: As a developer running a CLI login, I want the callback page my CLI serves right before it closes its server to show in the preview, but today it can be a 502
sources: ["PR #1027 review, 2026-12-23: Chromium, Workbench terminal, against Node v24.16.0"]
code: [packages/net/src/cross-realm/preview-port.ts, packages/workbench/src/glue/preview-port-wiring.ts, packages/workbench/src/workbench/internal/playground-preview-registry.ts]
---

## Context

```js
const server = require('http').createServer((req, res) => {
  res.end('<h1>done</h1>');
  server.close(() => console.log('closed'));
}).listen(3703);
```

`GET /cb`: Node `200 <h1>done</h1>`; the preview `502 preview-port bridge disposed` when the page hears of the
closed port before the reply (once `res.end(body, () => server.close())` won the race, once it lost). Another guest
process asking with `node:http` gets the 200 (ADR-0631 §5): the server's realm sends the reply and
stays until it is out. The page's `dispose` answers every pending request itself.

A killed server's pending requests must still settle at once
(`service-worker/preview-dispatch-termination-chokepoint`); at `dispose` the page cannot tell the two apart.
