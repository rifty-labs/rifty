---
area: net
status: draft
title: "npm `undici` makes no request, and `fetch` rejects once it is loaded"
created: 2026-12-25
why: "jsdom 30+ sends through it, so no test under jsdom makes a real request (`fetch`, `XMLHttpRequest`, so axios; `JSDOM.fromURL`; `resources: 'usable'`); `undici.request()` is common in servers and SDKs; here it rejects (`http.Agent.highWaterMark` to a project server, `net.connect` outside), and `require('undici')` alone makes the global `fetch` reject `fetch.dispatcher`"
sources: ["PR #1029, 2026-12-25"]
code: [packages/runtime-js/src/builtins/fetch/network.ts, packages/runtime-js/src/builtins/fetch/dispatcher.ts]
---

## Context

At load npm `undici` 7 puts its own `Agent` into `Symbol.for('undici.globalDispatcher.1')` if the slot is empty.
An `Agent` dials with `net.connect` and options of its own: rifty refuses the first of them to a project's port
(`http.Agent.highWaterMark`) and TCP to the outside (`net.connect`); Node's global `fetch` reads the same slot, and rifty's
refuses a dispatcher it cannot follow.

A dispatcher of rifty's in the slot makes `request`, `stream` and `fetch` of 7 and 8 work, on the project's servers and
outside (written and reviewed in PR #1029, taken out of it). Open there, each with a cell in the review's matrix:

- outside, an aborted upload does not run the `finally` of its generator, whose timer then holds the process;
- `close()`/`destroy()` do not see the global `fetch`'s requests to the outside: `destroy()` resolves, the request lives on;
- a caller's header equal to undici's default (`user-agent: undici`, `sec-fetch-mode: cors`) is dropped outside
  without a word;
- `compose()` and the dispatcher's events are missing.

Common rule: who starts an exchange ends it once and lets its producer go, whichever way the bytes travel.
