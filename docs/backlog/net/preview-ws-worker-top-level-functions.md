---
area: net
status: draft
title: A blob Worker whose program declares a top-level function or var named as a global the WebSocket bridge takes loses the bridge
created: 2026-12-31
why: in a classic Worker from a `blob:`, a top-level `function URL() {}` replaces the global's `URL` before rifty's bridge runs; the bridge takes the program's and the socket goes to the site, not the project
user_story: As a developer of a page whose Worker declares such a function at its top and opens a WebSocket, I want it to connect in the preview as on localhost, but today it does not, with only a line in the console
epic: fault-honest-sw-preview
sources: [packages/net/src/ws/browser-client-script.ts, tests/browser-unit/preview-shadowed-globals.spec.ts, tests/fixtures/preview-shadowed/page.html, tools/compat-matrix-generator/http-inventory.js]
code: [packages/net/src/ws/browser-client-script.ts]
---

## Context

Compat ⚠️ row "WebSocket of a page in the preview" (`http-inventory.js`) names it. Related, other
trigger: `preview-ws-in-a-worker-by-address.md`.

C09 (PR of `t3/fix-c09-worker-ws-bridge-shadowed-globals`): `install` takes the globals it uses as
properties of the global object (`var { URL, … } = this`, 32 names), and the text put before a classic
Worker's program names no binding: the program's top-level `let`/`const`/`class` are none of the global
object's. A top-level function is: instantiating the script writes it over the property before the
first line of rifty's prefix, which is in the same script. So does a `var` of a name the Worker has from
`WorkerGlobalScope.prototype` (`navigator`, `origin`, `setTimeout`, `clearTimeout`, `structuredClone`,
`importScripts`): an own property, `undefined` until its line runs.

Measured, Chromium (Playwright 1.60), a page of a real Node server beside the same page in the preview,
classic Worker and `SharedWorker`, the declaration and then `new WebSocket('ws://<page host>/echo')`;
without rifty each gives `hi` (the echo):

| top-level declaration | in the preview | console |
|---|---|---|
| `function` `Array`, `ArrayBuffer`, `BroadcastChannel`, `Event`, `EventTarget`, `Math`, `MessageEvent`, `Object`, `Promise`, `String`, `TextEncoder`, `URL`, `navigator` | a throw, 1006 or nothing within 2.5 s | the line below |
| `function` of the 18 other names | `hi` | the line below |
| any of these beside a `function console` | as without it | nothing |
| `var navigator` (empty, or not the browser's) | 1006 | nothing |
| `function origin` | `TypeError … Invalid URL` from the constructor | nothing |
| `var clearTimeout` | `TypeError` when the socket opens | nothing |
| `function window` | nothing | nothing |
| `var` or `function importScripts` with `var` or `function __proto__` (each alone: `hi`) | nothing | nothing |

The line, once a Worker, before the program runs: `[rifty] WebSocket: sockets may miss the project: the
program has its own URL`. By review probes only: `var setTimeout` (an unhandled `TypeError`, and
a port nobody listens on tells no end); a `var structuredClone` that is no function, at a `send` behind a `Blob`
(`TypeError`); `function XMLHttpRequest` in a Worker that makes another (the inner one has the browser's
`WebSocket`). A module Worker is not affected (its declarations are the module's), nor a page (its bridge
runs before its scripts).

Tried and measured further from the browser: the program as a second script (`importScripts(copy)`)
after the bridge. Its `SyntaxError` reads `Failed to execute 'importScripts' on 'WorkerGlobalScope': let
is disallowed as a lexically bound name` (browser: without the prefix; `preview-sockets.spec.ts` compares
it), its stack has the loader's frame, and `onerror`'s `filename` is not `location.href`.

## Question

In one classic script, is there a source of the browser's values that a program's hoisted functions
replace, or a load before the program's script that keeps its error texts, stack and filename as the
browser gives them? None found in C09.
