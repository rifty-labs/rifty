---
area: net
status: draft
title: Global `fetch` of a server a project process listens on fails
created: 2026-12-23
why: Node's `fetch('http://127.0.0.1:<port>')` reaches a server of another process; rifty hands the URL to the browser's `fetch`, which knows no such server, while `http.get` of the same URL works
sources: [Node v24.16.0 and Workbench COI probe 2026-12-23, PR of ADR-0647]
code: [packages/runtime-js/src/builtins/fetch/network.ts]
---

## Context

`node main.js` spawns `server.js` (`http.createServer`, `listen(0, '127.0.0.1')`), then asks it twice.
Node 24.16.0: `http.get` → `hello`, `fetch` → `hello`. rifty main, Workbench terminal: `http.get` →
`hello`, `fetch` → `TypeError: Failed to fetch`. A server of the same process was not measured.

## Question

Route a loopback URL of the global `fetch` as `node:http` does, bodies and abort included, or refuse
it by name? Trigger: a program that tests its own server with `fetch`.
