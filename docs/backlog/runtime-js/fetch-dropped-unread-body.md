---
area: runtime-js
status: draft
title: Dropping an unread fetch response can leave its connection and event-loop ref open
created: 2026-12-16
why: A guest that discards the reply from a stalled download can keep waiting for the event loop to drain after GC.
sources: [docs/adr/runtime-js/0541-run-node-fetch-classes-over-the-browser-i-o-boundary.md, tests/browser-unit/node-fetch-finalization.spec.ts]
code: [packages/runtime-js/src/builtins/fetch/network.ts, packages/runtime-js/src/builtins/fetch/platform.ts]
---

## Context

Chromium, 2026-12-25, main 33436c799d: `fetch(outside).then((r) => console.log(r.status))`, the answer 1 MB or 12 MB
and complete: the process does not exit in 9 s; 20 B and 60 KB exit at once. Node exits in 31 ms with 12 MB.
No deadline ends such a program: it runs until it is stopped (a no-COI command and `runBin` ended at 600 s before).

Node 24.16.0, loopback server sends 512 KiB and never ends. Drop both
Response and body without reading. On 1f3a518a3 and with the fetch abort fix,
both objects collect, but the server sees no close and `activeRefs()` stays
at 1. The fix also keeps the Request until `holdNetwork` releases that ref.
Live Node closes. The browser spec above retains the stream. This probe
uses Node as host transport. Chromium behavior remains open.

Reproduce from the repo root. Columns give mode, Response and body still
reachable, server saw close, and guest ref count.

```sh
for mode in node guest; do
  node --expose-gc --import tsx --input-type=module - "$mode" <<'JS'
import { once } from 'node:events';
import { createServer } from 'node:http';
import { setTimeout as wait } from 'node:timers/promises';
let refs, host = '127.0.0.1';
if (process.argv[2] === 'guest') {
  host = (await import('./packages/runtime-js/tests/fetch/outside-host.mjs')).outsideHost;
  (await import('./packages/runtime-js/src/builtins/fetch/install.ts')).installNodeFetch();
  refs = (await import('./packages/runtime-js/src/internal/event-loop-keepalive.ts')).activeRefs;
}
let closed = false;
const server = createServer((_, res) => {
  res.on('close', () => { closed = true });
  res.write(Buffer.alloc(512 * 1024));
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const ac = new AbortController();
const url = 'http://' + host + ':' + server.address().port;
const weak = await fetch(url, { signal: ac.signal }).then(r => [new WeakRef(r), new WeakRef(r.body)]);
await wait(150);
for (let i = 0; i < 10; i++) { globalThis.gc(); await wait(20) }
console.log(process.argv[2], weak.map(w => !!w.deref()), closed, refs?.());
ac.abort();
server.closeAllConnections();
server.close();
JS
done
```

```text
node [ false, false ] true undefined
guest [ false, false ] false 1
```

### Unread body in the root process

2026-12-17, main `f254b874a` and `0f24175ef`. A completed 65,537-byte
response fills the 64 KiB queue before the next pull can observe EOF.
The root still holds a ref at 200 ms. Aborting releases it. Node 24.16.0
prints 200 and exits 0 without reading or aborting.

```sh
node -e "fetch('data:text/plain,' + 'x'.repeat(65537)).then(r=>console.log(r.status))"
node --import tsx --input-type=module <<'JS'
import { installNodeFetch } from './packages/runtime-js/src/builtins/fetch/install.ts'
import { activeRefs } from './packages/runtime-js/src/internal/event-loop-keepalive.ts'
installNodeFetch()
const ctl = new AbortController()
const res = await fetch('data:text/plain,' + 'x'.repeat(65537), { signal: ctl.signal })
await new Promise(resolve => setTimeout(resolve, 200))
console.log(res.status, activeRefs())
ctl.abort()
console.log(activeRefs())
JS
```

Guest output is `200 1`, then `0`. Same-realm children have a separate
drain. See `packages/runtime-js/tests/fetch/child-fetch.fault.test.ts`.
