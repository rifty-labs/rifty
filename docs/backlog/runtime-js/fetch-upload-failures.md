---
area: runtime-js
status: draft
title: Fetch upload buffering changes source errors and hides early replies during a multipart stall
created: 2026-12-16
why: Callers can miss a failed upload's cause or keep waiting despite an immediate server reply.
sources: [docs/adr/runtime-js/0541-run-node-fetch-classes-over-the-browser-i-o-boundary.md]
code: [packages/runtime-js/src/builtins/fetch/network.ts]
---

## Context

On a6af0e88f, `uploadBytes` rejects with the Blob producer's error.
When a multipart File stalls, the guest has yet to send the request.
Node can already read a reply. Both differences precede cancellation
and GC. Revisit with runtime-js Fetch upload handling (ADR-0541 §4).

Node 24.16.0 at repo root. Booleans compare the rejection and its
cause to the original error.

```sh
node --import tsx --input-type=module <<'JS'
import { createServer } from 'node:http';
import { once } from 'node:events';
import { setTimeout as wait } from 'node:timers/promises';
const server = createServer((req, res) => { req.resume(); res.end('ok') });
server.listen(0, '127.0.0.1');
await once(server, 'listening');
for (const mode of ['node', 'guest']) {
  if (mode === 'guest') (await import('./packages/runtime-js/src/builtins/fetch/install.ts')).installNodeFetch();
  for (const fault of ['error', 'stall']) {
    const cause = new Error('source');
    const body = fault === 'error' ? new Blob(['x']) : new FormData();
    if (fault === 'stall') body.append('file', new Blob(['x']), 'x');
    (fault === 'error' ? body : body.get('file')).stream = () => new ReadableStream({ pull(c) { if (fault === 'error') c.error(cause) } });
    const ac = new AbortController();
    const result = fetch('http://127.0.0.1:' + server.address().port, {
      method: 'POST', body, signal: ac.signal,
    }).then(r => r.text(), e => [e.name, e === cause, e.cause === cause]);
    console.log(mode, fault, await Promise.race([result, wait(1000, 'pending', { ref: false })]));
    ac.abort();
  }
}
server.closeAllConnections();
server.close();
JS
```

```text
node error [ 'TypeError', false, true ]
node stall ok
guest error [ 'Error', true, false ]
guest stall pending
```
