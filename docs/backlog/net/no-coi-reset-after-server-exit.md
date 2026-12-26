---
area: net
status: draft
title: "no-COI: a request right after a server's `'exit'` can get `ECONNRESET` for `ECONNREFUSED`"
created: 2026-12-25
why: "a supervisor that dials the old port as its server exits reads `err.code`: Node says `ECONNREFUSED`, no-COI now and then says `ECONNRESET`"
sources: ["PR #1029 review, 2026-12-25: once in Chromium without COI, the next requests refused"]
code: [packages/net/src/cross-realm/loopback.ts, packages/net/src/cross-realm/realm-life.ts]
---

## Context

In no-COI the holder of a port is known by its Web Lock. Seen once, not reproduced on demand: the first request after
the server process's `'exit'` got `read ECONNRESET`, the following ones `ECONNREFUSED`. Unproven cause: the ended
Worker's lock is released a moment after `'exit'`, so the client still finds a holder, then sees it go.
