---
area: net
status: draft
title: "What a client `net.Socket`'s `'data'` listener throws reaches `'uncaughtException'`"
created: 2026-12-24
why: "The error is lost: no listener, no exit code, and the socket never closes; Node reports it and goes on"
sources: [tools/node-parity-runner/cases/process/throwing-callbacks.case.ts, docs/adr/runtime-js/0672-node-domain-is-node-s-lib-domain-js-over-the-async-context-frame.md]
code: [packages/net/src/http/registry-socket.ts]
---

## Context

Found 2026-12-24 beside `node:domain`, same process, Node v24.16.0 and rifty (`child-worker` parity harness):

```
const s = net.createServer((c) => c.end('hi')).listen(0, () => {
  net.connect(s.address().port).on('data', () => { throw new Error('x'); }).on('close', () => s.close());
});
```

Node: `uncaughtException` `x`, then `'close'`. rifty: neither, the process stays up. `RegistrySocket` pushes
in the promise that reads the response (`#push`, `#finish`): the throw rejects it.

## Next

Push in a job of its own that keeps the back-pressure answer (`deferTask`, as `ClientRequest`'s response).

## Challenge

challenge: 2026-12-24 — finding capture; no premise critic (README §Challenge)
