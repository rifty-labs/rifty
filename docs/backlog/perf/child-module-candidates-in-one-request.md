---
area: perf
subsystem: runtime-js
status: draft
title: Without cross-origin isolation a child asks its owner of each candidate file apart
created: 2026-12-27
why: Finding a module asks of one path at a time, each a synchronous request to the owner; one request for all candidates, with the found file's bytes, was built and measured at about 0.9 s of a React Router start, too little for a new kind of request.
code: [packages/runtime-js/src/module-loader/resolver.ts, packages/runtime-js/src/ipc/sync-rpc-fs.ts, packages/runtime-js/src/ipc/fs-rpc-protocol.ts]
---

## Context

`require('./x')` asks for `x`, `x.js`, `x.json`, … in turn, then reads the file found: in a no-COI child each is one synchronous XHR through the Service Worker (ADR-0539). A prototype, not on `main`, asked for the whole list in one `fs.firstOf` request; the reply carried the kinds up to the first match and the first 256 KB of the file found. Links and refusals stayed with the child's own view; in-memory stores kept asking path by path.

`react-router dev` (React Router 8.5.5, Vite 7.3.6), built packages, cold Chromium with no inspector, 2026-12-27. Both sides on `8eb94b4062`, which still remembered that a `package.json` was absent; without that memory both ask more often:

| | apart | one request |
|---|---|---|
| requests until the first page (one run) | 7,612 | 6,233 |
| until the port listens, median of 6 | 4.2 s | 3.4 s |
| until the first page, median of 6 | 6.4 s | 5.2 s |

Medians of the differences within the 6 interleaved pairs: 0.92 s and 0.81 s. The machine was loaded (load average about 20): the differences until the port ranged from −3.6 to 2.0 s, so the gain is an estimate.

An estimate from the price of a request on a CI runner under Playwright was 4.2 s: measure without an inspector, not from that price.

Declined for now: a second kind of request and a second way to read a file cost more than the gain is worth here.

## Question

Is there a real project whose start asks tens of thousands of requests to find its modules? Measure it on built packages first; only then is the one request worth taking up again.
