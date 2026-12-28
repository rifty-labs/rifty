---
area: net
status: draft
title: What a net.createServer 'data' listener throws goes to the client
created: 2026-12-27
why: a hand-written HTTP server over `net` whose 'data' listener throws lives on, its client gets the server's error; in Node the process reports it and ends
sources: ["PR #1782 review, 2026-12-27"]
code: [packages/net/src/net.ts]
---

## Context

`net.createServer((c) => c.on('data', () => { c.end(reply); throw new Error('ND'); }))`, asked by
`http.get` of the same program, an `uncaughtException` handler set. Node v24.16.0: the handler gets
`ND`, the client status 200. rifty: no handler runs, the client's request emits `'error'` `ND`.

`serveFramed` pushes the request inside its own promise, which takes the throw. A turn of its own
(`deferTask`, as `http/reply.ts` runs a write callback in) keeps it out of there. The pushes of the
upload are in the same promise, not probed.

## Next

Owner net. RED first: the program above, with and without the handler.
