---
area: net
status: draft
title: A program's global WebSocket to localhost leaves the project
created: 2026-12-23
why: new WebSocket('ws://localhost:3000') in a program dials the machine the browser runs on, not the project's own server
sources: [docs/adr/net/0151-http-websocket-upgrade-over-bridge.md]
code: [packages/runtime-js/src/builtins/host-async-keepalive.ts, packages/net/src/ws/in-process.ts]
---

## Context

Node 24's `WebSocket` is undici's; on rifty the global is the browser's, wrapped only to hold the
process (`installWebSocketKeepalive`). npm `ws` goes through `http.request` and does reach the
project's servers, in this process or another one. Same class as guest `fetch` before ADR-0633:
a loopback URL must name the project.

Reproduce: a `ws` server on 3000 and `new WebSocket('ws://localhost:3000')` in one program; Node
opens, rifty fires `error`, or opens a foreign server of the host machine.

Two processes, the same (2026-12-26, Chromium COI Workbench at `d6eca04747`, ws 8.23.4): `node server.js` listens
on 3117; `node c.mjs` opens npm `ws` and `new globalThis.WebSocket('ws://localhost:3117/s')`. In Node
v24.16.0 both get `welcome /s`. In rifty `ws` gets it, the global one gets no message.

## Next

Loopback URLs take the port bridge (`openWebSocketClientUpgrade`), others stay native. Events, close
codes and `binaryType` against live Node in a parity case.
