---
area: net
status: draft
title: "A program's `fetch` upload to its own `https.Server` leaves a `'close'` listener per wait on the client"
created: 2027-01-02
why: "each time the TLS client is full `askTls` adds a `'drain'` and a `'close'` listener and drops one; a long upload piles up `'close'` listeners on one request"
sources: ["PR #2211 review, 2026-12-31 (out of its scope, the same on main); code reading on main bbd24cd9be"]
code: [packages/net/src/https-page.ts, packages/net/src/https.ts]
---

## Context

`exchangeHttps` (`https.ts:80`): global `fetch` from a program to an `https:` loopback host of the project goes
through `askTls` (`https-page.ts:29`). It writes the request body part by part; where `client.write` returns false it
waits with `client.once('drain', …)` and `client.once('close', …)` (`https-page.ts:41`). `drain` comes, the
`'close'` listener stays. A body that fills the client N times leaves N `'close'` listeners until the request ends.

By reading only: whether it passes Node's limit of 10 with a real upload (`MaxListenersExceededWarning` on the
program's stderr; rifty's `EventEmitter` is Node's `lib/events.js`) is not run. A page's request (`askTlsForPage`) writes its body in one and
has no such wait.

## Next

First a row: a program's `fetch(…, { body: <stream of 64 MB>, duplex: 'half' })` to its `https.Server`; the program's
stderr beside Node 24.16.0's (no warning there) and the client's `'close'` listener count. Then the listener that did
not fire goes with the one that did.
