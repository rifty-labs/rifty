---
area: net
status: draft
title: Two requests on one socket before the first is answered (pipelining)
created: 2026-12-27
why: "undici with `pipelining` above 1 and clients that write requests ahead (autocannon `-p`) get `net.Socket.write.pipelining`"
sources: ["PR #1724, review round 2", docs/adr/net/0689-a-net-socket-carries-http-1-1-and-reads-the-bytes-a-program-writes-as-requests.md]
code: [packages/net/src/http/wire.ts]
---

## Context

Built and taken out in PR #1724 (in 9d7c2458f8): no client's default needs it, and its queue of unread writes was
the source of most order faults: an idle timer that cut the second answer, answers piling up behind a paused reader,
write callbacks that waited for a read.

## Next

Only for a real project that asks. The queue belongs behind `Wire.#settle`, not beside it. Oracle: parity
`http/socket-order` with a second request allowed while one is open (`FF`, `SF`, `S,F`, each before `E`, `C`, `K`,
`P`, `D`), Node 24.16.0; undici 6, 7, 8 with `pipelining: 3`; a paused reader holds the server.
