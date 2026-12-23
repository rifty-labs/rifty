---
area: net
status: draft
title: A client does not hear the end of an answer whose `Content-Length` is reached without `end()`
created: 2026-12-23
why: "`res.writeHead(200, { 'content-length': 5 }); res.write('whole')` without `end()`: Node's client gets `'end'`, rifty's waits for ever"
user_story: As a developer whose handler forgot `res.end()` after a full `Content-Length`, I want my client to finish as in Node, but today it hangs in rifty
sources: ["PR #1027 review round 5, 2026-12-23: parity http/server-close-matrix, cells `…/length-open/…`, Node v24.16.0"]
code: [packages/net/src/http/response.ts, packages/net/src/http/client-request.ts]
---

## Context

The registry carries a fetch Response whose body ends when its stream closes, and only `end()` closes it.
Same on main before PR #1027. `server.close()` finishes since it: the response counts its declared bytes.

## Question

Close the stream when the declared length is reached (what then of bytes written past it?), or let the
client count as Node's parser does?
