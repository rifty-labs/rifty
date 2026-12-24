---
area: net
status: draft
title: "server.close(cb) calls back while a reply to another process is in flight"
created: 2026-12-23
why: the usual graceful shutdown, `process.on('SIGTERM', () => server.close(() => process.exit(0)))`, drops the request it was meant to finish
sources: [docs/adr/kernel/0634-a-pid-names-a-live-process-of-the-project-and-is-not-used-again-in-a-stored-one.md]
code: [packages/net/src]
---

## Context

Found in the review of PR #1046. Older than it: main does the same with a timer in place of the signal.
A child serves a request with `setTimeout(() => res.end('hello'), 600)`; its parent asks with `http.get`
and sends SIGTERM once the request arrived; the listener is the one above.

| host | child | the parent's request |
|---|---|---|
| Node 24.16.0 | `closing`, `closed` after the reply, exit 0 | `hello` |
| COI Workbench | `closing`, `closed` at once, exit 0 | body `cross-realm loopback accepted but no reply` |

With client and server in one process `'close'` comes at once too, but the reply still arrives.
When it waits, it is told in the async context of the last exchange (ADR-0636; none now).

`server.close()` in the request handler, after `res.end()`, loses the reply too, and the child ends 1
with `InvalidStateError: … Channel is closed` on its stderr (no-COI SDK, 2026-12-24).

## Next

RED first: the program above, against live Node on the browser hosts.
